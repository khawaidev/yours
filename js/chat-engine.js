/**
 * Chat turn orchestrator (local-first).
 *
 * Persists the user turn, calls the stateless AI backend, persists every
 * returned text/media record locally, and emits a render model. Refreshing or
 * reopening the conversation always reads from IndexedDB, never from a
 * transient DOM state.
 */
(function () {
  var MEDIA_FOLLOWUPS = [
    'Hope you liked it!',
    'How is it?',
    'Hope I didn\'t disappoint',
    'Here, it\'s not the best tho.',
    'Let me know what you think 😊',
    'Was that okay? 🥰',
    'Tell me honestly… 👀'
  ];

  var EMOJI_FALLBACK_ACK = {
    IMAGE: "Wait—okay, give me a second… *fixes her hair* here goes. 📸",
    VIDEO: "You want a video? *laughs* alright, let me get ready. 🎥",
    VOICE: "Hold on… *clears her throat* okay, recording. 🎙️",
  };
  var CALL_FALLBACK = 'Stay right there… I\'m calling you. 📞';
  var ERROR_FALLBACK = "Something went wrong on my end — give me a moment and try again. 💕";
  var PENDING_GEN_PREFIX = 'yours_pending_gen_';
  var PENDING_GEN_TTL_MS = 3 * 60 * 1000;
  var chatChannel = null;
  try {
    if (typeof BroadcastChannel !== 'undefined') chatChannel = new BroadcastChannel('yours_chat_events');
  } catch (e) { chatChannel = null; }

  function pendingGenKey(userId, characterId) {
    return PENDING_GEN_PREFIX + String(userId || '') + '_' + String(characterId || '');
  }
  function setPendingGen(userId, characterId, state) {
    if (!userId || !characterId) return;
    var payload = Object.assign({}, state, {
      userId: userId,
      characterId: characterId,
      updatedAt: Date.now(),
    });
    try { localStorage.setItem(pendingGenKey(userId, characterId), JSON.stringify(payload)); } catch (e) {}
    try { if (chatChannel) chatChannel.postMessage({ type: 'pending-gen', state: payload }); } catch (e) {}
  }
  function clearPendingGen(userId, characterId) {
    if (!userId || !characterId) return;
    try { localStorage.removeItem(pendingGenKey(userId, characterId)); } catch (e) {}
    try { if (chatChannel) chatChannel.postMessage({ type: 'pending-gen-done', userId: userId, characterId: characterId }); } catch (e) {}
  }
  function listPendingGen(userId) {
    var out = {};
    if (!userId) return out;
    var prefix = PENDING_GEN_PREFIX + String(userId) + '_';
    var now = Date.now();
    try {
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (!k || k.indexOf(prefix) !== 0) continue;
        var raw = localStorage.getItem(k);
        if (!raw) continue;
        var parsed = JSON.parse(raw);
        if (!parsed || !parsed.characterId) continue;
        if (now - (parsed.updatedAt || 0) > PENDING_GEN_TTL_MS) {
          localStorage.removeItem(k);
          continue;
        }
        out[parsed.characterId] = parsed;
      }
    } catch (e) {}
    return out;
  }

  function nowIso() { return new Date().toISOString(); }
  function pickFollowUp() {
    return MEDIA_FOLLOWUPS[Math.floor(Math.random() * MEDIA_FOLLOWUPS.length)];
  }
  function dataUrlToBlob(dataUrl) {
    var m = /^data:([^;,]+);base64,(.*)$/s.exec(String(dataUrl || ''));
    if (!m) throw new Error('Unsupported media data');
    var bytes = atob(m[2]);
    var arr = new Uint8Array(bytes.length);
    for (var i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
    return new Blob([arr], { type: m[1] });
  }
  function base64ToBlob(base64, mimeType) {
    var bytes = atob(String(base64 || ''));
    var arr = new Uint8Array(bytes.length);
    for (var i = 0; i < bytes.length; i++) arr[i] = bytes.charCodeAt(i);
    return new Blob([arr], { type: mimeType || 'application/octet-stream' });
  }
  function blobToDataUrl(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = function () { reject(reader.error); };
      reader.readAsDataURL(blob);
    });
  }

  function ChatEngine(options) {
    this.userId = options.userId;
    this.character = options.character || {};
    this.conversation = options.conversation;
    this.onEvent = options.onEvent || function () {};
    this.sending = false;
    this.urlCache = Object.create(null);
    this.activePending = Object.create(null);
    this._destroyed = false;
  }

  ChatEngine.prototype.emit = function (type, payload) {
    if (this._destroyed) return;
    try { this.onEvent(type, payload); } catch (e) { console.warn('[ChatEngine] event handler failed', e); }
  };

  ChatEngine.prototype.init = async function () {
    if (!window.YoursStorage) throw new Error('Storage layer unavailable');
    var ready = await window.YoursStorage.initialize();
    if (!ready.ok) throw ready.error || new Error('Local storage initialization failed');
    if (!this.conversation) {
      this.conversation = await window.LocalStore.ensureConversation(this.userId, this.character.id, this.character.name);
    }
    if (this.conversation && this.character && this.character.id) {
      await window.LocalStore.updateConversation(this.conversation.id, { characterSnapshot: this.character });
    }
    return this.conversation;
  };

  ChatEngine.prototype._cacheUrl = async function (media) {
    if (!media || !media.id) return null;
    if (this.urlCache[media.id]) return this.urlCache[media.id];
    if (media.status === 'generating') return null;
    try {
      var blob = await window.OpfsStorage.getBlob(media);
      if (!blob) return null;
      var url = URL.createObjectURL(blob);
      this.urlCache[media.id] = url;
      return url;
    } catch (e) {
      return null;
    }
  };

  ChatEngine.prototype._dropUrl = function (mediaId) {
    if (!mediaId) return;
    if (this.urlCache[mediaId]) {
      try { URL.revokeObjectURL(this.urlCache[mediaId]); } catch (e) {}
      delete this.urlCache[mediaId];
    }
  };

  /**
   * A generation interrupted by a refresh/close would otherwise shimmer
   * forever. Anything still marked "generating" with no live generation in
   * this session is converted to a normal in-character failure bubble.
   */
  ChatEngine.prototype._cleanStalePending = async function (messages) {
    var changed = false;
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      if (m.status !== 'generating' || this.activePending[m.id]) continue;
      if (m.mediaId) {
        try { await window.LocalStore.updateMedia(m.mediaId, { status: 'failed', error: 'interrupted' }); } catch (e) {}
      }
      await window.LocalStore.updateMessage(m.id, {
        status: 'failed',
        content: m.kind === 'voice'
          ? "My mic just cut out — give me a second and try again. 💕"
          : "Hmm, the camera's being fussy — give me a moment and try again. 💕",
        mediaId: null,
        mediaKind: null,
      });
      changed = true;
    }
    return changed;
  };

  /** Build the render model (messages + resolved local media URLs). */
  ChatEngine.prototype.load = async function () {
    var messages = await window.LocalStore.getMessages(this.conversation.id, 600);
    if (await this._cleanStalePending(messages)) {
      messages = await window.LocalStore.getMessages(this.conversation.id, 600);
    }
    var out = [];
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      var media = null;
      var mediaUrl = null;
      if (m.mediaId) {
        media = await window.LocalStore.getMedia(m.mediaId);
        if (media) mediaUrl = await this._cacheUrl(media);
      }
      out.push(Object.assign({}, m, { media: media, mediaUrl: mediaUrl }));
    }
    return out;
  };

  ChatEngine.prototype.releaseUrls = function () {
    var keys = Object.keys(this.urlCache);
    for (var i = 0; i < keys.length; i++) {
      try { URL.revokeObjectURL(this.urlCache[keys[i]]); } catch (e) {}
    }
    this.urlCache = Object.create(null);
  };

  ChatEngine.prototype._history = async function (limit, excludeTurnId) {
    var messages = await window.LocalStore.getMessages(this.conversation.id, limit || 16);
    var out = [];
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      // The current user turn is sent separately as `userMessage`; including
      // it here would create two consecutive identical user turns.
      if (excludeTurnId && m.clientTurnId === excludeTurnId) continue;
      var content = m.content;
      if (!content) {
        if (m.kind === 'image') content = '[Photo]';
        else if (m.kind === 'video') content = '[Video]';
        else if (m.kind === 'voice') content = '[Voice message]';
      }
      out.push({ role: m.role === 'user' ? 'user' : 'character', content: content });
    }
    return out;
  };

  ChatEngine.prototype._latestMediaOfKind = async function (kind) {
    var messages = await window.LocalStore.getMessages(this.conversation.id, 400);
    for (var i = messages.length - 1; i >= 0; i--) {
      var m = messages[i];
      if (!m.mediaId) continue;
      var media = await window.LocalStore.getMedia(m.mediaId);
      if (!media || media.status !== 'completed' || media.kind !== kind) continue;
      if (media.source === 'upload') continue; // never edit the user's own upload
      return media;
    }
    return null;
  };

  ChatEngine.prototype._saveUserAttachment = async function (dataUrl) {
    if (!dataUrl) return null;
    var id = window.LocalStore.uuid();
    var blob = dataUrlToBlob(dataUrl);
    var mimeType = blob.type || 'image/jpeg';
    var stored = await window.OpfsStorage.save(id, blob, mimeType);
    return window.LocalStore.addMedia({
      id: id,
      userId: this.userId,
      conversationId: this.conversation.id,
      characterId: this.character.id,
      kind: 'image',
      mimeType: mimeType,
      fileName: 'attachment.' + (stored.ext || 'jpg'),
      sizeBytes: blob.size,
      storage: stored.storage,
      path: stored.path,
      ext: stored.ext,
      status: 'completed',
      source: 'upload',
      provider: 'user',
    });
  };

  ChatEngine.prototype._persistMessage = async function (data) {
    return window.LocalStore.addMessage(this.conversation.id, Object.assign({
      characterId: this.character.id,
      clientTurnId: this.turnId,
    }, data));
  };

  ChatEngine.prototype._ackText = function (intent) {
    return EMOJI_FALLBACK_ACK[intent] || "Okay… one sec. 💕";
  };

  ChatEngine.prototype._generateMedia = async function (request, opts) {
    var kind = request.type;
    var mediaId = window.LocalStore.uuid();
    var pending = await window.LocalStore.addMedia({
      id: mediaId,
      userId: this.userId,
      conversationId: this.conversation.id,
      characterId: this.character.id,
      kind: kind.toLowerCase(),
      mimeType: kind === 'IMAGE' ? 'image/jpeg' : (kind === 'VIDEO' ? 'video/mp4' : 'audio/mpeg'),
      status: 'generating',
      source: 'generated',
      provider: kind === 'VOICE' ? 'fish-audio' : 'deapi',
      prompt: request.prompt,
      nsfw: !!request.nsfw,
    });

    var pendingMessage = await this._persistMessage({
      role: 'character',
      content: '',
      kind: kind.toLowerCase(),
      mediaId: pending.id,
      mediaKind: kind.toLowerCase(),
      status: 'generating',
    });
    this.activePending[pendingMessage.id] = true;
    this.emit('render', await this.load());
    this.emit('typing', { mode: kind.toLowerCase(), pending: true });
    setPendingGen(this.userId, this.character.id, {
      conversationId: this.conversation.id,
      character: this.character,
      mode: kind.toLowerCase(),
      stage: 'media',
      request: request,
      mediaId: pending.id,
      pendingMessageId: pendingMessage.id,
      followUp: (opts && opts.followUp) || null,
      turnId: this.turnId,
    });

    try {
      var isPro = window.YoursAPI && YoursAPI.isPro ? await YoursAPI.isPro(this.userId) : false;
      if (!isPro) {
        await new Promise(function (resolve) { setTimeout(resolve, 5000); });
        await window.LocalStore.updateMedia(mediaId, { status: 'locked', error: null });
        await window.LocalStore.updateMessage(pendingMessage.id, {
          status: 'sent',
          mediaKind: kind.toLowerCase(),
          content: '',
          metadata: { premiumLocked: true, lockedKind: kind.toLowerCase() },
        });
        delete this.activePending[pendingMessage.id];
        this.emit('typing', null);
        this.emit('render', await this.load());
        return { id: mediaId, status: 'locked', kind: kind.toLowerCase() };
      }

      var blob, mimeType, transcript = null, provider = pending.provider;
      if (kind === 'IMAGE' || kind === 'VIDEO') {
        var payload = {
          userId: this.userId,
          characterId: this.character.id,
          prompt: request.prompt,
          usesPreviousMedia: !!request.usesPreviousMedia,
          nsfw: !!request.nsfw,
        };
        if (request.usesPreviousMedia) {
          try {
            var prev = await this._latestMediaOfKind(kind === 'IMAGE' ? 'image' : 'video');
            if (prev) {
              payload.previousNsfw = !!prev.nsfw;
              var prevBlob = await window.OpfsStorage.getBlob(prev);
              if (prevBlob) payload.referenceImage = await blobToDataUrl(prevBlob);
            }
          } catch (e) {}
        }
        var result = kind === 'IMAGE'
          ? await window.YoursAPI.aiGenerateImage(payload)
          : await window.YoursAPI.aiGenerateVideo(payload);
        if (!result || !result.dataUrl) throw new Error('Generation returned no media');
        if (kind === 'IMAGE' && result.provider) provider = result.provider;
        mimeType = result.mimeType || (kind === 'IMAGE' ? 'image/jpeg' : 'video/mp4');
        blob = dataUrlToBlob(result.dataUrl);
      } else {
        var history = await this._history(8, this.turnId);
        var voice = await window.YoursAPI.aiGenerateVoice({
          userId: this.userId,
          characterId: this.character.id,
          prompt: request.prompt,
          history: history,
        });
        if (!voice || !voice.audioBase64) throw new Error('Voice generation returned no audio');
        mimeType = voice.mimeType || 'audio/mpeg';
        transcript = voice.transcript || null;
        blob = base64ToBlob(voice.audioBase64, mimeType);
      }

      var stored = await window.OpfsStorage.save(mediaId, blob, mimeType);
      var updated = await window.LocalStore.updateMedia(mediaId, {
        status: 'completed',
        mimeType: mimeType,
        sizeBytes: blob.size,
        storage: stored.storage,
        path: stored.path,
        ext: stored.ext,
        transcript: transcript,
        provider: provider,
        nsfw: (kind === 'IMAGE' && result && typeof result.nsfw === 'boolean') ? result.nsfw : !!request.nsfw,
        error: null,
      });
      this._dropUrl(mediaId);

      await window.LocalStore.updateMessage(pendingMessage.id, {
        status: 'sent',
        mediaKind: kind.toLowerCase(),
        content: transcript || '',
        metadata: transcript ? { transcript: transcript } : null,
      });

      // Persist a short AI-generated follow-up so it survives refresh too.
      var followUp = (opts && opts.followUp && String(opts.followUp).trim())
        ? String(opts.followUp).trim()
        : pickFollowUp();
      await this._persistMessage({
        role: 'character',
        content: followUp,
        kind: 'text',
      });

      delete this.activePending[pendingMessage.id];
      this.emit('typing', null);
      this.emit('render', await this.load());
      return updated;
    } catch (err) {
      console.error('[ChatEngine] media generation failed:', err);
      var isInsufficient = err && (err.code === 'INSUFFICIENT_TOKENS' || err.status === 402);
      await window.LocalStore.updateMedia(mediaId, { status: 'failed', error: (err && err.message) || String(err) });
      await window.LocalStore.updateMessage(pendingMessage.id, {
        status: 'failed',
        content: isInsufficient
          ? (err.message || 'Not enough Love Tokens. Top up to continue.')
          : (kind === 'VOICE'
            ? "My mic just cut out — give me a second and try again. 💕"
            : "Hmm, the camera's being fussy — give me a moment and try again. 💕"),
        mediaId: null,
        mediaKind: null,
      });
      delete this.activePending[pendingMessage.id];
      this.emit('typing', null);
      this.emit('render', await this.load());
      if (isInsufficient) {
        this.emit('insufficientTokens', { error: err, message: err.message, required: err.required, balance: err.balance });
      }
      this.emit('error', err);
      return null;
    }
  };

  ChatEngine.prototype._callAllowed = async function (trigger) {
    if (trigger !== 'emotion') return true;
    var key = 'call_cooldown_' + this.userId + '_' + this.character.id;
    var last = await window.LocalStore.getSetting(key, 0);
    var cooldown = 15 * 60 * 1000; // short cooldown for spontaneous calls
    if (last && Date.now() - Number(last) < cooldown) return false;
    await window.LocalStore.setSetting(key, Date.now(), this.userId);
    return true;
  };

  /**
   * Send one user turn.
   * opts: { text, imageDataUrl, forceIntent }
   */
  ChatEngine.prototype.send = async function (opts) {
    if (this.sending) return null;
    opts = opts || {};
    var text = String(opts.text || '').trim();
    if (!text && !opts.imageDataUrl) return null;

    this.sending = true;
    this.turnId = window.LocalStore.uuid();
    var self = this;

    try {
      var attachment = null;
      if (opts.imageDataUrl) attachment = await this._saveUserAttachment(opts.imageDataUrl);

      await this._persistMessage({
        role: 'user',
        content: text,
        kind: attachment ? 'image' : 'text',
        mediaId: attachment ? attachment.id : null,
        mediaKind: attachment ? 'image' : null,
      });
      this.emit('render', await this.load());
      this.emit('typing', { mode: 'typing' });
      setPendingGen(this.userId, this.character.id, {
        conversationId: this.conversation.id,
        character: this.character,
        mode: 'typing',
        stage: 'respond',
        text: text,
        forceIntent: opts.forceIntent || null,
        hasImageAttachment: !!attachment,
        turnId: this.turnId,
      });

      // Local RAG retrieval. Skip until the embedding model is warm so the
      // first message is never delayed by a model download.
      var memories = [];
      try {
        if (window.YoursMemory && window.YoursMemory.isReady()) {
          memories = await Promise.race([
            window.YoursMemory.retrieve(this.userId, this.character.id, text, 5),
            new Promise(function (resolve) { setTimeout(function () { resolve([]); }, 3500); }),
          ]);
        } else if (window.YoursMemory) {
          window.YoursMemory.warm();
        }
      } catch (e) { memories = []; }

      var history = await this._history(16, this.turnId);
      var mediaMessages = await window.LocalStore.getMessages(this.conversation.id, 60);
      var hasPreviousMedia = mediaMessages.some(function (m) { return !!m.mediaId; });

      var result = await window.YoursAPI.aiRespond({
        userId: this.userId,
        characterId: this.character.id,
        history: history,
        userMessage: { text: text, image: opts.imageDataUrl || null },
        forceIntent: opts.forceIntent || null,
        hasPreviousMedia: hasPreviousMedia,
        memories: memories.map(function (m) { return m.content; }),
      });

      if (!result || !result.intent) throw new Error('No intent returned');

      var intent = result.intent;
      var mediaRequests = result.intents || [];
      var persistedText = false;

      if (intent === 'TEXT' || intent === 'MIXED' || intent === 'CLARIFICATION' || intent === 'VOICE_CALL') {
        var replyText = intent === 'CLARIFICATION'
          ? (result.clarification || result.reply)
          : result.reply;
        if (replyText) {
          await this._persistMessage({ role: 'character', content: replyText, kind: 'text' });
          persistedText = true;
        }
      }

      if (intent === 'IMAGE' || intent === 'VIDEO' || intent === 'VOICE' || mediaRequests.length) {
        var pureMedia = intent === 'IMAGE' || intent === 'VIDEO' || intent === 'VOICE';
        var ack = result.acknowledgement || (pureMedia && mediaRequests[0] ? this._ackText(mediaRequests[0].type) : null);
        if (ack) {
          await this._persistMessage({ role: 'character', content: ack, kind: 'text' });
          persistedText = true;
        }
        this.emit('typing', null);
        this.emit('render', await this.load());

        var lastText = '';
        var mediaOpts = Object.assign({}, opts, { followUp: result.followUp || null });
        for (var i = 0; i < mediaRequests.length; i++) {
          var got = await this._generateMedia(mediaRequests[i], mediaOpts);
          if (got && got.transcript) lastText = got.transcript;
        }
        this._backgroundMemory(text, result.reply || ack || lastText);
        clearPendingGen(this.userId, this.character.id);
        this.sending = false;
        return result;
      }

      // Never leave the turn without an in-character line.
      if (!persistedText) {
        await this._persistMessage({
          role: 'character',
          content: "I'm right here with you.",
          kind: 'text',
        });
      }
      clearPendingGen(this.userId, this.character.id);
      this.emit('typing', null);
      this.emit('render', await this.load());
      this.sending = false;
      this._backgroundMemory(text, result.reply || '');
      return result;
    } catch (err) {
      clearPendingGen(this.userId, this.character.id);
      console.error('[ChatEngine] send failed:', err);
      var isInsufficient = err && (err.code === 'INSUFFICIENT_TOKENS' || err.status === 402);
      var detail = err && err.message ? err.message : String(err);
      var storageMsg = window.YoursStorage ? window.YoursStorage.describeError(err) : detail;
      await this._persistMessage({
        role: 'character',
        content: isInsufficient
          ? (detail || 'Not enough Love Tokens. Top up to continue.')
          : (ERROR_FALLBACK + (window._debugErrors ? (' (' + detail + ')') : '')),
        kind: 'text',
        status: 'failed',
      }).catch(function () {});
      this.emit('typing', null);
      this.emit('render', await this.load().catch(function () { return []; }));
      if (isInsufficient) {
        this.emit('insufficientTokens', { error: err, message: detail, required: err.required, balance: err.balance });
      }
      this.emit('error', { error: err, message: storageMsg });
      this.sending = false;
      return null;
    }
  };

  ChatEngine.prototype._backgroundMemory = function (userText, aiText) {
    if (!window.YoursMemory || !userText) return;
    var self = this;
    setTimeout(function () {
      window.YoursMemory.indexTurn(self.userId, self.character.id, self.conversation.id, userText, aiText)
        .catch(function () {});
    }, 0);
  };

  ChatEngine.prototype.seedIfEmpty = async function (greeting) {
    var count = await window.LocalStore.countMessages(this.conversation.id);
    if (count > 0) return false;
    var characterGreeting = this.character && this.character.first_message
      ? String(this.character.first_message).trim()
      : '';
    await this._persistMessage({
      role: 'character',
      content: greeting || characterGreeting || ('Hey, I\'m ' + (this.character.name || 'here') + '. I\'m so happy you found me — tell me about your day! 💕'),
      kind: 'text',
    });
    this.emit('render', await this.load());
    return true;
  };

  ChatEngine.prototype.reset = async function () {
    await window.LocalStore.resetCharacter(this.userId, this.character.id);
    // Recreate the conversation record so the chat keeps working.
    this.conversation = await window.LocalStore.ensureConversation(this.userId, this.character.id, this.character.name);
    if (this.character && this.character.id) {
      await window.LocalStore.updateConversation(this.conversation.id, { characterSnapshot: this.character });
    }
    this.releaseUrls();
    var firstMessage = this.character && this.character.first_message
      ? String(this.character.first_message).trim()
      : '';
    await this.seedIfEmpty(firstMessage || 'Fresh start... what shall we talk about? ✨');
  };

  ChatEngine.prototype.destroy = function () {
    this._destroyed = true;
    this.releaseUrls();
  };

  var activeResumes = {};
  ChatEngine.listPending = listPendingGen;
  ChatEngine.clearPending = clearPendingGen;
  ChatEngine.resumeAllPending = async function (userId, onUpdate) {
    if (!userId || !window.LocalStore || !window.YoursAPI) return;
    var pendingMap = listPendingGen(userId);
    var charIds = Object.keys(pendingMap);
    for (var i = 0; i < charIds.length; i++) {
      (async function (entry) {
        var lockKey = userId + ':' + entry.characterId;
        if (activeResumes[lockKey]) return;
        activeResumes[lockKey] = true;
        try {
          if (typeof onUpdate === 'function') onUpdate(entry);
          var conv = await window.LocalStore.ensureConversation(userId, entry.characterId, (entry.character && entry.character.name) || 'Character');
          var eng = new ChatEngine({
            userId: userId,
            character: entry.character || { id: entry.characterId, name: 'Character' },
            conversation: conv,
          });
          eng.turnId = entry.turnId || window.LocalStore.uuid();

          if (entry.stage === 'respond') {
            var history = await eng._history(16, eng.turnId);
            var mediaMessages = await window.LocalStore.getMessages(conv.id, 60);
            var hasPreviousMedia = mediaMessages.some(function (m) { return !!m.mediaId; });
            var res = await window.YoursAPI.aiRespond({
              userId: userId,
              characterId: entry.characterId,
              userMessage: { text: entry.text || '', image: null },
              history: history,
              memories: [],
              semanticMemories: [],
              forceIntent: entry.forceIntent || null,
              hasPreviousMedia: hasPreviousMedia,
            });
            var intent = res.intent || 'TEXT';
            var mediaRequests = Array.isArray(res.intents) ? res.intents : [];
            if (intent === 'TEXT' || intent === 'MIXED' || intent === 'CLARIFICATION' || intent === 'VOICE_CALL') {
              var replyText = intent === 'CLARIFICATION' ? (res.clarification || res.reply) : res.reply;
              if (replyText) await eng._persistMessage({ role: 'character', content: replyText, kind: 'text' });
            }
            if (intent === 'IMAGE' || intent === 'VIDEO' || intent === 'VOICE' || mediaRequests.length) {
              var pureMedia = intent === 'IMAGE' || intent === 'VIDEO' || intent === 'VOICE';
              var ack = res.acknowledgement || (pureMedia && mediaRequests[0] ? eng._ackText(mediaRequests[0].type) : null);
              if (ack) await eng._persistMessage({ role: 'character', content: ack, kind: 'text' });
              if (typeof onUpdate === 'function' && mediaRequests[0]) {
                onUpdate(Object.assign({}, entry, { mode: String(mediaRequests[0].type || 'image').toLowerCase() }));
              }
              for (var j = 0; j < mediaRequests.length; j++) {
                await eng._generateMedia(mediaRequests[j], { followUp: res.followUp || null });
              }
            }
            clearPendingGen(userId, entry.characterId);
          } else if (entry.stage === 'media' && entry.request && entry.mediaId && entry.pendingMessageId) {
            var kind = String(entry.request.type || 'IMAGE').toUpperCase();
            var existingMedia = await window.LocalStore.getMedia(entry.mediaId);
            if (existingMedia && (existingMedia.status === 'completed' || existingMedia.status === 'locked')) {
              clearPendingGen(userId, entry.characterId);
            } else {
              var isProResume = window.YoursAPI && YoursAPI.isPro ? await YoursAPI.isPro(userId) : false;
              if (!isProResume) {
                await new Promise(function (resolve) { setTimeout(resolve, 5000); });
                await window.LocalStore.updateMedia(entry.mediaId, { status: 'locked', error: null });
                await window.LocalStore.updateMessage(entry.pendingMessageId, {
                  status: 'sent',
                  mediaKind: kind.toLowerCase(),
                  content: '',
                  metadata: { premiumLocked: true, lockedKind: kind.toLowerCase() },
                });
                clearPendingGen(userId, entry.characterId);
              } else {
              var blob, mimeType, transcript = null;
              if (kind === 'IMAGE' || kind === 'VIDEO') {
                var payload = {
                  userId: userId,
                  characterId: entry.characterId,
                  prompt: entry.request.prompt,
                  usesPreviousMedia: !!entry.request.usesPreviousMedia,
                  nsfw: !!entry.request.nsfw,
                };
                if (entry.request.usesPreviousMedia) {
                  try {
                    var prevMedia = await eng._latestMediaOfKind(kind === 'IMAGE' ? 'image' : 'video');
                    if (prevMedia) payload.previousNsfw = !!prevMedia.nsfw;
                  } catch (e) {}
                }
                var r = kind === 'IMAGE'
                  ? await window.YoursAPI.aiGenerateImage(payload)
                  : await window.YoursAPI.aiGenerateVideo(payload);
                if (!r || !r.dataUrl) throw new Error('Generation returned no media');
                mimeType = r.mimeType || (kind === 'IMAGE' ? 'image/jpeg' : 'video/mp4');
                blob = dataUrlToBlob(r.dataUrl);
              } else {
                var hist = await eng._history(8, eng.turnId);
                var voice = await window.YoursAPI.aiGenerateVoice({
                  userId: userId,
                  characterId: entry.characterId,
                  prompt: entry.request.prompt,
                  history: hist,
                });
                if (!voice || !voice.audioBase64) throw new Error('Voice generation returned no audio');
                mimeType = voice.mimeType || 'audio/mpeg';
                transcript = voice.transcript || null;
                blob = base64ToBlob(voice.audioBase64, mimeType);
              }
              var stored = await window.OpfsStorage.save(entry.mediaId, blob, mimeType);
              await window.LocalStore.updateMedia(entry.mediaId, {
                status: 'completed',
                mimeType: mimeType,
                sizeBytes: blob.size,
                storage: stored.storage,
                path: stored.path,
                ext: stored.ext,
                transcript: transcript,
                provider: (kind === 'IMAGE' && r && r.provider) ? r.provider : (kind === 'VOICE' ? 'fish-audio' : 'deapi'),
                nsfw: (kind === 'IMAGE' && r && typeof r.nsfw === 'boolean') ? r.nsfw : !!entry.request.nsfw,
                error: null,
              });
              await window.LocalStore.updateMessage(entry.pendingMessageId, {
                status: 'sent',
                mediaKind: kind.toLowerCase(),
                content: transcript || '',
                metadata: transcript ? { transcript: transcript } : null,
              });
              var followUp = (entry.followUp && String(entry.followUp).trim()) ? String(entry.followUp).trim() : pickFollowUp();
              await eng._persistMessage({ role: 'character', content: followUp, kind: 'text' });
              clearPendingGen(userId, entry.characterId);
              }
            }
          } else {
            clearPendingGen(userId, entry.characterId);
          }
          if (typeof onUpdate === 'function') onUpdate(Object.assign({}, entry, { done: true }));
        } catch (err) {
          console.warn('[ChatEngine] resumePending failed:', err);
          clearPendingGen(userId, entry.characterId);
          if (typeof onUpdate === 'function') onUpdate(Object.assign({}, entry, { done: true, error: err }));
        } finally {
          delete activeResumes[lockKey];
        }
      })(pendingMap[charIds[i]]);
    }
  };

  window.ChatEngine = ChatEngine;
})();

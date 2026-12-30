// ── Event Handler ────────────────────────────────────────────

function activateSession(contextLength) {
  // Called when we detect a live session (from session.ready, REST, or any engine event)
  if (state.sessionActive) return;
  state.sessionActive = true;
  if (!state.sessionStart) state.sessionStart = new Date();
  if (standaloneTimeout) { clearTimeout(standaloneTimeout); standaloneTimeout = null; }
  enableControls(true);
  document.getElementById('connLabel').textContent = '';
  // Sync context length from engine if available
  if (contextLength) setSlider('sliderCtxLen', 'valCtxLen', contextLength);
}

// Which governance.alert frames become a line in the chat panel, and how they
// read. Operator notes (source 'operator', any severity — see
// conversationLoop.ts queueOperatorNote) and the lazy model's busy/waiting
// notices (source 'llama-cpp', severity 'info'), and a critical or high fault
// of the model server, which a phone has no other place to read (it has no
// Governance screen). Everything else stays in the tool feed. Pure; lifted by text in engine/__tests__/dashboard/lazyBusyNotice.test.ts.
function alertChatLine(event) {
  if (!event) return null;
  if (event.source === 'operator') return 'operator: ' + (event.message || '');
  if (event.source === 'llama-cpp' && event.severity === 'info') return 'model: ' + (event.message || '');
  if (event.source === 'llama-cpp' && (event.severity === 'critical' || event.severity === 'high')) return 'model server: ' + (event.message || '');
  // The image box's look (engine/vision): what it read, or that it did not answer (design §2 goal 6).
  if (event.source === 'vision' && event.severity === 'info') return 'image box: ' + (event.message || '');
  return null;
}

/**
 * Governance's "Turns" is the engine's own count (`countUserTurns`, engine/dashboard/server.ts), asked for when it can
 * have changed. The page counted for itself until 2026-12-30, tool calls too, and said 8 where the engine said 3.
 * A page off this PC has no Governance screen and does not ask.
 */
function readTurnCount() {
  if (window.__CYNCO_REMOTE) return;
  var asked = readTurnCount.asked = (readTurnCount.asked || 0) + 1;
  fetch('/api/session').then(function(r) { return r.json(); }).then(function(data) {
    if (asked !== readTurnCount.asked || !data || typeof data.turns !== 'number') return; // (another: a later question is on its way)
    if (data.turns === state.turnCount) return;
    state.turnCount = data.turns;
    renderConnection();
  }).catch(function(err) { console.warn('[session] turn count: ' + err.message); });
}

function handleEvent(event) {
  // Any engine event means a session is active — detect late connections
  var liveEvents = ['governance.status', 'context.status', 'tool.start', 'tool.complete',
    's2.decision', 'vibe.state_changed', 'vibe.confidence_update', 'message.complete'];
  if (!state.sessionActive && liveEvents.indexOf(event.type) >= 0) {
    activateSession(event.contextLength || null);
  }

  switch (event.type) {
    case 'session.ready':
      state.model = event.model || '';
      state.tier = event.tier || (event.contextLength > 65536 ? 'advanced' : event.contextLength > 16384 ? 'standard' : 'basic');
      state.sessionStart = new Date();
      state.turnCount = 0;
      if (event.projectPath) setCodingCwd(event.projectPath);
      activateSession(event.contextLength);
      break;

    case 'model.serving':
      // A model switch took (F292): the header and the list of every open page follow, the phone's included.
      state.model = event.model || state.model;
      if (event.contextLength) setSlider('sliderCtxLen', 'valCtxLen', event.contextLength);
      loadModels();
      break;

    case 'governance.status':
      state.governance = event;
      // Predictions and contracts update per turn — fetch via REST
      fetchPredictions();
      fetchContracts();
      if (typeof readTurnCount === 'function') readTurnCount();
      brainTurnSeparator();
      break;

    case 'context.status':
      state.context = event;
      // Keep context length slider in sync with actual engine value
      if (event.contextLength) setSlider('sliderCtxLen', 'valCtxLen', event.contextLength);
      break;

    case 'tool.start': {
      var entry = {
        ts: new Date(),
        toolName: event.toolName || 'unknown',
        toolId: event.toolId || '',
        status: 'running',
        target: summarizeInput(event.toolName, event.input),
        latency: null,
        startTime: Date.now(),
      };
      state.toolFeed.unshift(entry);
      if (state.toolFeed.length > MAX_FEED) state.toolFeed.pop();
      // Ensure tool counters exist
      if (!state.tools[event.toolName]) state.tools[event.toolName] = { success: 0, failure: 0 };
      // Chat tab: show tool start
      closeChatThinking();
      var chatTarget = summarizeInput(event.toolName, event.input);
      var chatToolId = appendChatTool(event.toolName, chatTarget, 'running', null, event.input);
      turnToolStarts(event.toolId || event.toolName, event.toolName || 'a tool', chatToolId);
      // The RenderUI surface is placed under this row (ui.render arrives before tool.complete).
      if (event.toolName === 'RenderUI') genuiToolRows[event.toolId || ''] = chatToolId;
      break;
    }

    case 'file.diff':
      appendChatDiff(event.path || '', event.changeType || 'modify', event.hunks || []);
      break;

    case 'governance.alert': {
      // Critical/high alerts (a refused llama-server spawn, an exhausted restart
      // budget) land in the tool feed as a red entry so they are seen where the
      // work is watched, not only in the engine log (F140/F143).
      if (event.severity === 'critical' || event.severity === 'high') {
        state.toolFeed.unshift({ ts: new Date(), toolName: 'ALERT ' + (event.source || ''), toolId: '', status: 'error',
          target: String(event.message || ''), latency: null, startTime: Date.now() });
        if (state.toolFeed.length > MAX_FEED) state.toolFeed.pop();
        renderToolFeed();
      }
      // Some alerts are for the person in the chat, whatever their severity:
      // the operator's own note acknowledgement, and the lazy engine's "GPU busy
      // with <trigger>" (wakefulness slice 2) — without it the phone sees up to
      // 30 minutes of silence. alertChatLine() decides (lazyBusyNotice.test.ts).
      var chatLine = alertChatLine(event);
      if (chatLine !== null) appendChatMsg(event.source === 'llama-cpp' && event.severity !== 'info' ? 'fault' : 'system', chatLine);
      break;
    }

    case 'mission.operator_note': {
      // Phase 2c-ii §X1: the acknowledgement above says the note landed
      // somewhere; this frame says what became of it — queued, delivered at a
      // specific iteration, or dropped and why. All three must be
      // distinguishable in the chat panel, or "queued" silently standing in
      // for "dropped" is the F32 mistake with a new coat of paint.
      var noteStatus;
      if (event.dropped) noteStatus = 'dropped (' + event.dropped + ')';
      else if (typeof event.deliveredAtIteration === 'number') noteStatus = 'delivered at iteration ' + event.deliveredAtIteration;
      else noteStatus = 'queued → …';
      // Review minor #12: say whose note it was. A driver probe re-injected
      // mid-mission used to render exactly like something the operator typed.
      var noteWho = event.source === 'driver' ? '[driver]' : '[operator]';
      appendChatMsg('system', noteWho + ' note "' + (event.text || '') + '": ' + noteStatus);
      break;
    }

    case 'tool.complete': {
      var name = event.toolName || 'unknown';
      if (!state.tools[name]) state.tools[name] = { success: 0, failure: 0 };
      if (event.isError) state.tools[name].failure++;
      else state.tools[name].success++;
      // Update matching feed entry
      for (var i = 0; i < state.toolFeed.length; i++) {
        if (state.toolFeed[i].toolId === event.toolId && state.toolFeed[i].status === 'running') {
          state.toolFeed[i].status = event.isError ? 'error' : 'success';
          state.toolFeed[i].latency = state.toolFeed[i].startTime ? Date.now() - state.toolFeed[i].startTime : null;
          break;
        }
      }
      // An AskUser call that ended while its card was still open was withdrawn
      // (session switch) or timed out; the card must not stay answerable.
      if (name === 'AskUser') closeOpenAskCards(toolResultText(event));
      closeOpenApprovalCards(name, toolResultText(event));
      // Chat tab: update tool status
      var active = turnToolEnds(event.toolId || event.toolName);
      if (active) {
        var chatDetail = finishChatTool(active.chatId, event.isError, active.took);
        if (chatDetail) chatDetail.textContent = toolResultText(event).slice(0, 2000);
      }
      break;
    }

    case 's2.decision': {
      var dec = {
        ts: new Date(),
        decision: event.decision || '',
        agentId: event.agentId || '',
        reason: event.reason || '',
        gpuUtil: event.gpuUtil,
        queueDepth: event.queueDepth,
      };
      state.s5Decisions.unshift(dec);
      if (state.s5Decisions.length > MAX_DECISIONS) state.s5Decisions.pop();
      break;
    }

    case 's5.decision': {
      var s5dec = {
        ts: new Date(),
        decision: (event.contextAction || 'proceed') + (event.toolRestriction ? ' | tools: ' + [].concat(event.toolRestriction).join(', ') : ''),
        agentId: 'S5',
        reason: event.reasoning || '',
      };
      state.s5Decisions.unshift(s5dec);
      if (state.s5Decisions.length > MAX_DECISIONS) state.s5Decisions.pop();
      renderS5();
      break;
    }

    case 'governance.recommendation': {
      // S5 would do this and did not. Shown in the Governance tab's S5 list, and in the
      // chat when it is a revert; the page offers no way to act on one (recommendationEntry).
      var rec = recommendationEntry(event);
      state.s5Decisions.unshift({ ts: new Date(), decision: rec.decision, agentId: 'S5', reason: rec.reason });
      if (state.s5Decisions.length > MAX_DECISIONS) state.s5Decisions.pop();
      renderS5();
      if (rec.chatLine !== null) appendChatMsg('system', rec.chatLine);
      break;
    }

    case 'config.current':
      state.config = event.config;
      syncConfigToSliders(event.config);
      break;

    case 'config.updated':
      // Response to our POST; clear applied changes
      break;

    case 'stream.thinking':
      clearModelWait();
      turnThinks();
      appendChatThinking(event.text || '');
      brainOnThinking(event.text || '');
      break;

    case 'stream.token':
      clearModelWait();
      turnWrites();
      brainMaybeCloseThinking();
      // Chat tab: stream assistant text
      if (event.text) {
        var msgs = document.getElementById('chatMessages');
        if (msgs) {
          var lastEl = msgs.lastElementChild;
          if (lastEl && lastEl.classList.contains('chat-msg-assistant')) {
            mdStreamAppend(lastEl, event.text);
          } else if (event.text.trim()) { // an answer does not begin with a blank: one between two calls is no piece of it
            closeChatThinking();
            clearChatCitations(); // a new assistant message: last turn's sources no longer apply
            var div = document.createElement('div');
            div.className = 'chat-msg chat-msg-assistant';
            div.setAttribute('data-raw', event.text);
            msgs.appendChild(div);
            mdScheduleRender(div);
          }
        }
      }
      break;

    case 'message.complete':
      if (typeof readTurnCount === 'function') readTurnCount();
      closeChatThinking();
      mdFlushStream();
      finalizeGenuiSurfaces(); // a surface still partial here never got its final frame
      if (typeof genuiModelAfterTurn === 'function') genuiModelAfterTurn(); // a 3D view whose edits this turn applied loads its model again
      closeCardsNotPending([], true); // nothing waits for an answer once the turn is over
      chatTurnEnds();
      // The engine's own word that a Stop took effect (the loop returns at its
      // signal check and says so), so no client has to guess when it did.
      if (event.stopReason === 'aborted') appendChatMsg('system', 'Stopped.');
      markSaveableReplies();
      break;

    case 'approval.request':
      appendApprovalCard(event); // docked: the turn is open and waits for the owner (refreshDock)
      break;

    // The model's AskUser question. Without this arm the question was never
    // shown, the broker's 300 s timer answered '' and the model carried on.
    case 'ask.request':
      appendAskCard(event);
      break;

    case 'control.signals':
      state.controlSignals = event;
      renderControlSignals();
      break;

    case 'trajectory.turn':
      state.trajectoryTurns = (state.trajectoryTurns || 0) + 1;
      state.trajectoryTaskId = event.taskId;
      renderTrajectory();
      // Refresh training data counts every 10 turns
      if (state.trajectoryTurns % 10 === 0) fetchTrainingData();
      break;

    case 'bestOfN.start':
      state.bestOfN = event.payload || event;
      renderBestOfN();
      break;

    case 'brain.uncertainty':
      brainOnUncertainty(event.points || []);
      break;

    case 'brain.toolUncertainty':
      brainOnToolUncertainty(event.points || []);
      break;

    case 'brain.toolDivergence':
      brainOnToolDivergence(event);
      break;

    case 'brain.workspace':
      brainOnWorkspace(event);
      break;

    case 'brain.tier':
      brainOnTier(event);
      break;

    // A refused project.open (unknown slug, missing chat, a frame the command
    // schema refuses) arrives as session.error; without this arm the page
    // showed nothing at all and the next message went to the coding session.
    case 'session.error': {
      var errText = String(event.error || 'unknown engine error');
      // The busy guard's answer to a message sent mid-turn (this page gates its
      // own box, so this one came from another client) and a refused frame do
      // not end the turn in flight; an engine error does.
      var errBusy = /^busy:/.test(errText);
      var errRefusal = /^(command frame|project\.open) refused/.test(errText);
      appendChatMsg('system', errBusy ? 'Not sent: ' + errText : 'error: ' + errText);
      if (errText.indexOf('project.open') >= 0) projStatus('projectsStatus', 'err', event.error);
      if (!errBusy && !errRefusal) { chatTurnEnds(); if (typeof genuiModelAfterTurn === 'function') genuiModelAfterTurn(); }
      // A re-open this page sent to a restarted engine, refused: the pane must
      // not keep its strip over the coding session.
      onProjectOpenRefused(event.error);
      // A busy answer to another client's message does not end the turn this
      // page may be drawing a surface for.
      if (!errBusy) finalizeGenuiSurfaces();
      break;
    }

    // A RenderUI surface (engine/genui): partial frames while the call streams,
    // one final frame per call, spec:null when the call was withdrawn.
    case 'ui.render':
      upsertSurface(event);
      break;

    // A generated picture changed state (engine/imagegen, F174): keyed on the
    // image key, so every Image showing it fills in and no surface is touched.
    case 'ui.image':
      applyUiImage(event);
      break;

    // The sub-agents (the bar beside the chat, chat-bar.js), each keyed by its agent's id.
    case 'subagent.spawned':
    case 'subagent.tool':
    case 'subagent.complete':
      chatBarHearsAgent(event);
      break;

    // The whole state of a workflow, sent at each change and sometimes twice.
    case 'workflow.status':
      chatBarHearsWorkflow(event);
      break;

    // ── Projects mode ──
    case 'project.opened':
      openingHears(event.slug ? { slug: event.slug, chat: event.chat } : null);
      onProjectOpened(event);
      if (typeof readTurnCount === 'function') readTurnCount();
      break;

    case 'project.citations':
      renderChatCitations(event);
      break;

    case 'project.ingest':
      onProjectIngest(event);
      break;
  }
}

function summarizeInput(toolName, input) {
  if (!input) return '';
  if (typeof input === 'string') return input.slice(0, 60);
  if (input.file_path) return String(input.file_path).slice(0, 60);
  if (input.path) return String(input.path).slice(0, 60);
  if (input.pattern) return String(input.pattern).slice(0, 60);
  if (input.command) return String(input.command).slice(0, 60);
  if (input.query) return String(input.query).slice(0, 60);
  var s = JSON.stringify(input);
  return s.length > 60 ? s.slice(0, 57) + '...' : s;
}


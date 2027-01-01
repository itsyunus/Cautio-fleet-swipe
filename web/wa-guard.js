// "sent" records a completed Send action for counts and duplicate prevention.
// A lost reply stays on hold across reloads. Never store the message or media.
const waGuard = (() => {
  const prefix = "fleet_wa_receipt_v2:";
  const retention = 2 * 60 * 60 * 1000;
  const summaries = new Set(["all_offline","all_clear_snapshot","fleet_snapshot_summary"]);
  const memory = new Map();
  const callbacks = new Map();
  const normalize = text => String(text || "").toLowerCase().replace(/[*_~`]/g,"").replace(/\s+/g," ").trim();

  // Two independent 32-bit accumulators for compact comparison keys.
  function compact(text) {
    let a = 2166136261, b = 5381;
    for (let i=0;i<text.length;i++) {
      a = Math.imul(a ^ text.charCodeAt(i),16777619);
      b = Math.imul(b,33) ^ text.charCodeAt(i);
    }
    return (a>>>0).toString(36) + "-" + (b>>>0).toString(36);
  }
  function scope(client = state.activeClient, dry = state.settings.dry_run) {
    const day = state.shiftDate || new Date().toLocaleDateString("en-CA",{timeZone:"Asia/Kolkata"});
    return compact(JSON.stringify([dry,normalize(client),day,state.slot]));
  }
  function prepare(post) {
    if (post.waKey) return post;
    const dry = post.dry_run ?? state.settings.dry_run;
    const support = post.kind === "cc_support_message";
    const mapping = support ? post : state.overview?.mapping || {};
    const group = post.whatsapp_group ?? mapping.whatsapp_group ?? "";
    const link = post.whatsapp_link ?? mapping.whatsapp_link ?? "";
    const client = support ? group || link : post.client;
    const context = scope(client,dry);
    const summary = post.summary_id || (summaries.has(post.kind) ? context + "-" + post.kind : "");
    const identity = summary || (post.alert_id != null
      ? "alert:" + post.alert_id
      : JSON.stringify([normalize(post.message), (post.images || []).map(url => compact(String(url)))]));
    const key = compact(JSON.stringify([dry,normalize(client),identity]));
    return {...post, message:ensureBoldTeamMention(post.message),dry_run:dry,waScope:context,waKey:key,
      whatsapp_group:group,whatsapp_link:link,summary_id:summary};
  }
  function read(key) {
    try {
      const raw = localStorage.getItem(prefix+key);
      if (raw) return JSON.parse(raw);
    } catch {}
    return memory.get(key);
  }
  function store(record, required = false) {
    try { localStorage.setItem(prefix+record.key,JSON.stringify(record)); }
    catch {
      if (required && !record.dry) throw Error("Cannot save the send guard. Free browser storage before posting.");
    }
    memory.set(record.key,record);
  }
  function records() {
    const keys = new Set(memory.keys());
    try {
      for (const key of Object.keys(localStorage)) {
        if (key.startsWith(prefix)) keys.add(key.slice(prefix.length));
      }
    } catch {}
    const found = [];
    for (const key of keys) {
      const record = read(key);
      if (!record || Date.now()-record.at >= retention) {
        memory.delete(key);
        callbacks.delete(key);
        try { localStorage.removeItem(prefix+key); } catch {}
      } else found.push(record);
    }
    return found;
  }
  function relevant(post) {
    const p = prepare(post);
    const r = read(p.waKey);
    if (!r) return null;
    const ttl = r.status !== "sent" || p.summary_id || p.alert_id != null ? retention : 180000;
    return Date.now()-r.at < ttl ? r : null;
  }
  function status(client = state.activeClient) {
    const context = scope(client);
    const rows = records().filter(r => r.scope === context && !r.support);
    const sent = rows.filter(r => r.status === "sent");
    return {
      sent:sent.length,
      alerts:sent.filter(r => !r.summary).length,
      fatigue:sent.filter(r => r.fatigue).length,
      issue:rows.find(r => ["unknown","checking"].includes(r.status)) ||
        rows.find(r => ["failed","retry"].includes(r.status)),
    };
  }
  function vehicleKey(post) {
    const veh = normalize(post?.vehicle_number).replace(/[^a-z0-9]/g, "");
    const kind = normalize(post?.alert_type || post?.kind || "");
    if (!veh || !kind || summaries.has(post?.kind) || post?.kind === "cc_support_message") return "";
    const dry = post.dry_run ?? state.settings.dry_run;
    const client = post.client || state.activeClient || "";
    return compact(JSON.stringify([dry, normalize(client), "veh", veh, kind]));
  }
  function findVehicleMatch(post) {
    const p = prepare(post);
    const vKey = vehicleKey(p);
    if (!vKey) return null;
    return records().find(r =>
      r.vehKey === vKey &&
      r.scope === p.waScope &&
      r.key !== p.waKey &&
      ["sent", "checking", "unknown"].includes(r.status)
    ) || null;
  }
  function isDuplicate(post) {
    if (relevant(post)?.status === "sent") return true;
    return findVehicleMatch(post)?.status === "sent";
  }
  function entry(post,id,status,at=Date.now()) {
    return {key:post.waKey,scope:post.waScope,dry:post.dry_run,id,status,at,
      vehKey:vehicleKey(post),
      support:post.kind === "cc_support_message",summary:!!post.summary_id,
      fatigue:!!post.is_fatigue,kind:post.kind};
  }
  function sent(post, id, manual=false) {
    const r = entry(prepare(post),id,"sent");
    store({...r,manual});
    callbacks.delete(r.key);
    render();
  }
  function hydrate(items) {
    for (const item of items || []) {
      if (!item.client || !item.message || item.kind === "crm_update" || item.ok === false) continue;
      const at = Number(/^out_(\d{13})_/.exec(item.id)?.[1]) || Date.parse(item.timestamp);
      if (!at || Date.now()-at >= retention || at>Date.now()+60000) continue;
      if (summaries.has(item.kind) && !item.summary_id) continue;
      const p = prepare(item);
      if (read(p.waKey)) continue;
      // Outbox rows from a different working hour can suppress duplicate alerts
      // but must never fill in this hour's CRM counts.
      store({...entry(p,item.request_id || item.id,"sent",at),scope:item.wa_scope || ""});
    }
  }
  function block(post) {
    const existing = relevant(post);
    if (existing) {
      if (existing.status === "sent") {
        toast(post.summary_id ? "This fleet update was already posted for this hour." : "This message was already posted recently.","warn");
        return true;
      }
      if (["checking","unknown"].includes(existing.status)) {
        review(existing);
        return true;
      }
    }
    const vehMatch = findVehicleMatch(post);
    if (vehMatch) {
      if (vehMatch.status === "sent") {
        toast(`Guardrail: same alert for ${post.vehicle_number || "this vehicle"} was already posted this hour.`,"warn");
        return true;
      }
      review(vehMatch);
      return true;
    }
    return false;
  }
  function draftFailed(post, complete, error) {
    // Do not let a failed preview erase a concurrent send or its receipt.
    const prior = relevant(post);
    if (prior && !["failed","retry","skipped"].includes(prior.status)) return;
    const unknown = !!(error.sendAttempted || error.duplicateBlocked);
    const id = error.request_id || makeWaRequestId("draft");
    const issue = {...entry(post,id,unknown ? "unknown" : "failed"),retry_of:prior?.retry_of};
    store(issue);
    callbacks.set(post.waKey,{post,complete});
    render();
  }
  function completed(result, requestId) {
    if (!result?.ok || result.dry_run || result.receipt_skipped) return false;
    return result.verified === true ||
      (result.dispatched === true && !!requestId && result.request_id === requestId);
  }
  async function run(post, complete) {
    const p = prepare(post);
    const transact = async lock => {
      if (!lock) throw Error("This WhatsApp message is being handled in another tab.");
      if (block(p)) throw Error("Message held to prevent a duplicate. Check WhatsApp status.");
      if (p.dry_run !== state.settings.dry_run || p.waScope !== scope(p.kind==="cc_support_message" ? p.whatsapp_group || p.whatsapp_link : p.client)) {
        throw Error("The client hour or posting mode changed. Review this post again.");
      }
      const previous = relevant(p);
      const retry = previous?.retry_of || "";
      const request = {...p,request_id:makeWaRequestId(p.action || "send"),retry_of:retry};
      const checking = entry(p,request.request_id,"checking");
      store(checking,true);
      render();
      let result;
      try {
        result = await dispatchWhatsAppPost(request);
        if (!result?.ok || (p.dry_run ? result.dry_run !== true : !completed(result, request.request_id))) {
          throw Object.assign(Error(result?.error || "The bridge did not return a matching Send response."),{sendAttempted:!p.dry_run});
        }
      } catch (error) {
        const unknown = !p.dry_run && !!(error.sendAttempted || error.duplicateBlocked);
        const issue = {...checking,at:Date.now(),status:unknown ? "unknown" : "failed",
          id:error.request_id || request.request_id,retry_of:retry};
        store(issue);
        callbacks.set(p.waKey,{post:p,complete});
        render();
        throw error;
      }
      sent(p,request.request_id);
      return result;
    };
    const result = navigator.locks
      ? await navigator.locks.request(prefix+p.waKey,{ifAvailable:true},transact)
      : await transact(true);
    // A rendering, outbox or CRM error after acknowledgement cannot undo Send.
    await complete(result);
    return result;
  }

  function render() {
    const bar = $("wa-delivery");
    if (!bar || !state.activeClient) return;
    const {issue,sent} = status();
    const busy = issue?.status === "checking" && Date.now()-issue.at < 135000;
    const text = issue ? (busy ? "Submitting to WhatsApp…" :
      issue.status === "failed" ? "WhatsApp post failed. Retry the post or review it." :
      issue.status === "retry" ? "Ready to retry. Send the post again when ready." :
      "WhatsApp response lost. Post held to prevent a duplicate.") :
      sent ? sent+" WhatsApp "+(sent === 1 ? "post " : "posts ")+(state.settings.dry_run ? "simulated" : "submitted") : "";
    bar.dataset.delivery = issue ? (busy ? "checking" : "review")
      : sent ? (state.settings.dry_run ? "simulated" : "submitted") : "idle";
    bar.classList.toggle("hidden",!text);
    bar.classList.toggle("needs-review",!!issue);
    $("wa-delivery-text").textContent = text;
    const button = $("wa-delivery-check");
    button.classList.toggle("hidden",!issue || busy);
    button.onclick = () => review(issue);
    if (busy) {
      clearTimeout(render.timer);
      render.timer = setTimeout(render,135100-(Date.now()-issue.at));
    }
    const crm = $("crm-delivery");
    crm.textContent = text || (state.queue.length ? "" : "No WhatsApp post submitted for this client this hour.");
    crm.classList.toggle("hidden",state.earlierHour || !crm.textContent);
  }

  function review(record) {
    const r = record && read(record.key);
    if (!r || ["sent","skipped"].includes(r.status)) return;
    if (r.status==="checking" && Date.now()-r.at<135000) {
      toast("A send may still be in progress. Wait for the Send action to finish.","warn");
      return;
    }
    const dialog = $("wa-resolution");
    const task = callbacks.get(r.key);
    const pending = r.status==="unknown" || r.status==="checking";
    const label = task?.post.whatsapp_group || state.overview?.mapping?.whatsapp_group || state.activeClient;
    const time = new Date(r.at).toLocaleTimeString();
    $("wa-resolution-title").textContent = pending ? "Check WhatsApp" : "WhatsApp post not sent";
    $("wa-resolution-info").textContent = pending
      ? "Check " + label + " for the " + time + " message. A clock means it is still pending. Wait for a check mark before counting it."
      : "Retry from the original post or queue. Skipping leaves it out of the submitted count.";
    $("wa-resolution-message").textContent = task?.post.message || (r.summary ? "Fleet update" : "Alert") + " · " + time;
    $("wa-resolution-sent").hidden = $("wa-resolution-retry").hidden = !pending;
    $("wa-resolution-skip").hidden = pending;
    const resolve = async choice => {
      const current = read(r.key);
      dialog.close();
      if (current?.id !== r.id || current.status !== r.status) return render();
      if (choice==="sent") {
        store({...r,status:"sent",manual:true});
        callbacks.delete(r.key);
        render();
        if (task && r.scope===scope() && state.activeClient===task.post.client) {
          recordManualPost(task.post,label);
          await task.complete({ok:true,manual:true,outboxQueued:true});
        } else if (r.scope===scope() && !r.summary) {
          state.postedCount++;
          if (r.fatigue) state.fatiguePostedCount++;
        }
        updateDonePill();
      } else {
        store({...r,status:choice,retry_of:pending ? r.id : r.retry_of || ""});
        callbacks.delete(r.key);
        if (choice==="skipped") {
          const item = state.queue.find(q => q.waKey===r.key);
          if (item) removeQueuedPost(item);
        }
        render();
      }
    };
    $("wa-resolution-sent").onclick = () => resolve("sent");
    $("wa-resolution-retry").onclick = () => resolve("retry");
    $("wa-resolution-skip").onclick = () => resolve("skipped");
    $("wa-resolution-close").onclick = () => dialog.close();
    if (!dialog.open) dialog.showModal();
  }
  return {completed,prepare,scope,status,block,review,render,run,sent,hydrate,relevant,draftFailed,vehicleKey,isDuplicate};
})();

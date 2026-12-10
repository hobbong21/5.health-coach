const chats = [];
const AVATAR_COLORS = 7;
const backIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5M11 6l-6 6 6 6" /></svg>';
const savedIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4.5A1.5 1.5 0 0 1 7.5 3h9A1.5 1.5 0 0 1 18 4.5V21l-6-4-6 4Z" /></svg>';

const appRoot = document.querySelector("#app-root");
const loginView = document.querySelector("#login-view");
const messengerView = document.querySelector("#messenger-view");
const chatList = document.querySelector("#chat-list");
const threadMessages = document.querySelector("#thread-messages");
const threadBody = document.querySelector("#thread-body");
const toast = document.querySelector("#toast");
const chatSearch = document.querySelector("#chat-search");
const messageInput = document.querySelector("#message-input");
const workspaceView = document.querySelector("#workspace-view");
const detailPanel = document.querySelector("#detail-panel");
let activeChatId = null;
let currentUser = null;
let realtime = null;
let activeFilter = "all";
let activeView = "chats";
let activeSettingsSection = "profile";
const defaultSettings = {
  displayName: "윤서",
  bio: "천천히, 잘 연결되기",
  lastSeen: "everyone",
  notifyMessages: true,
  notifyGroups: false,
  notifySound: true,
  showOnline: true,
  readReceipts: true,
  compactList: false,
  accent: "blue",
};
let settings = loadSettings();
let toastTimer;

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem("gpass-settings") ?? "{}");
    return { ...defaultSettings, ...saved };
  } catch {
    return { ...defaultSettings };
  }
}

function saveSettings() {
  try {
    localStorage.setItem("gpass-settings", JSON.stringify(settings));
  } catch {
    showToast("브라우저 저장이 꺼져 있어 이 설정은 유지되지 않습니다.");
  }
}

function safeText(value) {
  return String(value).replace(/[&<>"']/gu, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]);
}


async function api(path, { method = "GET", body, headers = {} } = {}) {
  const response = await fetch(`/api${path}`, {
    method,
    credentials: "same-origin",
    headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return null;
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error?.message ?? payload.message ?? "서버 요청을 처리하지 못했습니다.");
    error.status = response.status;
    error.code = payload.error?.code;
    throw error;
  }
  return payload;
}

function formatMessageTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? "" : date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
}

// Initial-letter avatars: accounts have no uploaded photos, so none are invented.
function avatarInitials(name) {
  const words = String(name ?? "").trim().split(/\s+/u).filter(Boolean);
  return words.slice(0, 2).map((word) => [...word][0]).join("").toLocaleUpperCase("ko") || "?";
}

function avatarColor(seed) {
  return [...String(seed ?? "")].reduce((sum, character) => sum + character.codePointAt(0), 0) % AVATAR_COLORS;
}

function avatarMarkup(name, seed, { saved = false, extraClass = "" } = {}) {
  if (saved) return `<span class="avatar avatar-saved ${extraClass}" aria-hidden="true">${savedIcon}</span>`;
  return `<span class="avatar avatar-c${avatarColor(seed ?? name)} ${extraClass}" aria-hidden="true">${safeText(avatarInitials(name))}</span>`;
}

function paintAvatar(element, name, seed, { saved = false } = {}) {
  if (!element) return;
  element.className = element.className.replace(/\bavatar-(?:c\d|saved)\b/gu, "").trim();
  element.style.backgroundImage = "";
  if (saved) {
    element.classList.add("avatar-saved");
    element.innerHTML = savedIcon;
    return;
  }
  element.classList.add(`avatar-c${avatarColor(seed ?? name)}`);
  element.textContent = avatarInitials(name);
}

function formatListTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "";
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return formatMessageTime(value);
  if (now - date < 6 * 24 * 60 * 60 * 1000) return date.toLocaleDateString("ko-KR", { weekday: "short" });
  return date.toLocaleDateString("ko-KR", date.getFullYear() === now.getFullYear()
    ? { month: "numeric", day: "numeric" }
    : { year: "2-digit", month: "numeric", day: "numeric" });
}

function formatMessageDay(value) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return "";
  const today = new Date();
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  const label = date.toLocaleDateString("ko-KR", { month: "long", day: "numeric", weekday: "short" });
  if (date.toDateString() === today.toDateString()) return `오늘 · ${label}`;
  if (date.toDateString() === yesterday.toDateString()) return `어제 · ${label}`;
  return date.getFullYear() === today.getFullYear()
    ? label
    : date.toLocaleDateString("ko-KR", { year: "numeric", month: "long", day: "numeric" });
}

function mapConversation(record) {
  const title = record.kind === "self"
    ? "나에게 보내기"
    : record.kind === "group"
      ? record.title
      : record.members[0]?.displayName ?? record.members[0]?.email ?? "새 대화";
  return {
    id: record.id,
    kind: record.kind,
    name: title,
    status: record.kind === "self" ? "개인 보관함" : record.kind === "group" ? `멤버 ${record.memberCount}명` : record.members[0]?.email ?? "계정 사용자",
    lastMessageAt: record.lastMessageAt,
    time: record.lastMessageAt ? formatListTime(record.lastMessageAt) : "",
    preview: record.lastMessage,
    unread: record.unreadCount,
    peerReadAt: record.peerReadAt,
    saved: record.kind === "self",
    group: record.kind === "group",
    memberCount: record.memberCount,
    members: record.members,
    messages: [],
  };
}

function updateCounters() {
  const unread = chats.filter((chat) => chat.unread > 0).length;
  const badge = document.querySelector("#unread-count");
  badge.textContent = String(unread);
  badge.classList.toggle("hidden", unread === 0);
}

// The server owns conversation metadata; loaded messages and local-only
// pin/mute state are owned by this tab and must survive a metadata refresh.
async function refreshConversations() {
  const result = await api("/conversations");
  const previous = new Map(chats.map((chat) => [chat.id, chat]));
  const updated = result.conversations.map((record) => {
    const chat = mapConversation(record);
    const prior = previous.get(chat.id);
    if (prior) Object.assign(chat, { messages: prior.messages, pinned: prior.pinned, muted: prior.muted });
    return chat;
  });
  chats.splice(0, chats.length, ...updated);
  updateCounters();
  if (!chats.some((chat) => chat.id === activeChatId)) activeChatId = chats[0]?.id ?? null;
  renderChats();
  if (activeView === "chats") renderThread();
}

function markActiveChatRead() {
  const chat = activeChat();
  if (!chat || document.hidden) return;
  api(`/conversations/${encodeURIComponent(chat.id)}/read`, { method: "POST", body: {} }).catch(() => {});
}

// The status line stays hidden while connected, like a messenger's "Connecting…" bar.
function setConnection(text, connected) {
  const label = document.querySelector("#connection-label");
  label.textContent = text;
  label.classList.toggle("is-connected", connected);
}

function connectRealtime() {
  if (realtime?.connected) return;
  if (typeof window.io !== "function") {
    setConnection("실시간 연결 모듈 없음", false);
    return;
  }
  realtime = window.io({ withCredentials: true, reconnection: true, reconnectionAttempts: 8 });
  realtime.on("connect", () => setConnection("서버에 연결됨", true));
  realtime.on("disconnect", () => setConnection("연결 대기 중…", false));
  realtime.on("connect_error", () => setConnection("연결 중…", false));
  realtime.on("conversation:new", async () => {
    try { await refreshConversations(); } catch { /* Keep the last loaded conversation view. */ }
  });
  realtime.on("conversation:read", ({ conversationId, userId, readAt }) => {
    const chat = chats.find((item) => item.id === conversationId);
    if (!chat) return;
    if (userId === currentUser?.id) {
      chat.unread = 0;
      updateCounters();
      renderChats();
      return;
    }
    if (readAt && (!chat.peerReadAt || readAt > chat.peerReadAt)) chat.peerReadAt = readAt;
    if (chat.id === activeChatId && activeView === "chats") renderThread();
  });
  realtime.on("message:new", (message) => receiveMessage(message));
  realtime.on("message:deleted", ({ conversationId, messageId }) => {
    const chat = chats.find((item) => item.id === conversationId);
    if (!chat) return;
    chat.messages = chat.messages.filter((message) => message.id !== messageId);
    if (chat.id === activeChatId && activeView === "chats") renderThread();
    refreshConversations().catch(() => {});
  });
  realtime.on("typing", ({ conversationId, userId, isTyping }) => {
    if (userId === currentUser?.id) return;
    const chat = chats.find((item) => item.id === conversationId);
    if (!chat) return;
    clearTimeout(chat.typingTimer);
    chat.typing = isTyping;
    // A lost "stopped typing" event must not leave the indicator on.
    if (isTyping) chat.typingTimer = setTimeout(() => { chat.typing = false; renderTypingStatus(); }, 6000);
    renderTypingStatus();
  });
  realtime.on("relation:updated", (relation) => window.PassViews?.onRelationUpdated?.(relation));
  realtime.on("group:updated", (payload) => window.PassViews?.onGroupUpdated?.(payload));
  realtime.on("disconnect", () => {
    // The server ends calls whose signaling socket drops, so the local call ends too.
    if (!call) return;
    cleanupCall();
    showToast("서버 연결이 끊어져 통화를 종료했습니다.");
  });
  realtime.on("call:incoming", ({ callId, conversationId, caller }) => {
    if (call) return;
    call = newCall({ id: callId, conversationId, peerName: caller?.displayName ?? "알 수 없는 사용자", role: "callee", phase: "incoming" });
    renderCall();
  });
  realtime.on("call:accepted", async ({ callId }) => {
    const owner = call;
    if (!owner || owner.id !== callId || owner.role !== "caller") return;
    owner.phase = "connecting";
    renderCall();
    try {
      owner.pc = createPeer(owner);
      await owner.pc.setLocalDescription(await owner.pc.createOffer());
      if (call !== owner) return;
      const { type, sdp } = owner.pc.localDescription;
      realtime.emit("call:signal", { callId, description: { type, sdp } });
    } catch {
      failCall(owner, "통화 연결을 준비하지 못했습니다.");
    }
  });
  realtime.on("call:signal", async ({ callId, description, candidate }) => {
    const owner = call;
    if (!owner || owner.id !== callId) return;
    const pc = owner.pc ?? (owner.stream ? (owner.pc = createPeer(owner)) : null);
    if (!pc) return;
    try {
      if (description) {
        await pc.setRemoteDescription(description);
        for (const queued of owner.pendingCandidates.splice(0)) await pc.addIceCandidate(queued);
        if (description.type === "offer") {
          await pc.setLocalDescription(await pc.createAnswer());
          if (call !== owner) return;
          const { type, sdp } = pc.localDescription;
          realtime.emit("call:signal", { callId, description: { type, sdp } });
        }
      } else if (candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(candidate);
        else if (owner.pendingCandidates.length < 64) owner.pendingCandidates.push(candidate);
      }
    } catch {
      failCall(owner, "통화 연결 정보를 처리하지 못했습니다.");
    }
  });
  realtime.on("call:ended", ({ callId, reason }) => {
    if (!call || call.id !== callId) return;
    const message = callEndMessage(call, reason);
    cleanupCall();
    if (message) showToast(message);
  });
}

// Voice calls: at most one per tab. The `call` object owns the microphone stream,
// the peer connection and the duration ticker until cleanupCall() releases them.
const callOverlay = document.querySelector("#call-overlay");
const callAudio = document.querySelector("#call-audio");
const CALL_START_ERRORS = {
  already_in_call: "다른 탭이나 기기에서 이미 통화 중입니다.",
  busy: "상대가 다른 통화 중입니다.",
  offline: "상대가 지금 접속해 있지 않아 통화를 걸 수 없습니다.",
  unsupported: "1:1 대화에서만 음성 통화를 할 수 있습니다.",
  capacity: "서버의 동시 통화 수가 가득 찼습니다. 잠시 후 다시 시도해 주세요.",
};
let call = null;
let rtcConfig = null;

function newCall(fields) {
  return { id: null, stream: null, pc: null, pendingCandidates: [], muted: false, connectedAt: null, ticker: null, ...fields };
}

function formatDuration(milliseconds) {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function renderCall() {
  if (!call) {
    callOverlay.classList.add("hidden");
    callOverlay.dataset.phase = "idle";
    return;
  }
  callOverlay.classList.remove("hidden");
  callOverlay.dataset.phase = call.phase;
  paintAvatar(document.querySelector("#call-avatar"), call.peerName, call.conversationId);
  document.querySelector("#call-peer-name").textContent = call.peerName;
  document.querySelector("#call-status").textContent = {
    outgoing: call.id ? "호출 중…" : "마이크 준비 중…",
    incoming: "음성 통화 수신 중…",
    connecting: "연결 중…",
    active: formatDuration(Date.now() - (call.connectedAt ?? Date.now())),
    unstable: "연결이 불안정합니다 · 다시 연결하는 중…",
  }[call.phase] ?? "";
  const mute = document.querySelector("#call-mute");
  mute.setAttribute("aria-pressed", String(call.muted));
  document.querySelector("#call-mute-label").textContent = call.muted ? "음소거 해제" : "음소거";
  document.querySelector("#call-hangup-label").textContent = call.phase === "incoming" ? "거절" : call.phase === "outgoing" ? "취소" : "종료";
}

function callEndMessage(ended, reason) {
  const duration = ended.connectedAt ? formatDuration(Date.now() - ended.connectedAt) : null;
  const caller = ended.role === "caller";
  return {
    declined: caller ? "상대가 통화를 거절했습니다." : null,
    missed: caller ? "상대가 응답하지 않았습니다." : `부재중 통화 · ${ended.peerName}`,
    canceled: caller ? null : `${ended.peerName}님이 통화를 취소했습니다.`,
    answered_elsewhere: "다른 탭에서 통화를 받았습니다.",
    disconnected: "상대의 연결이 끊어져 통화를 종료했습니다.",
  }[reason] ?? (duration ? `통화 종료 · ${duration}` : "통화가 종료되었습니다.");
}

function cleanupCall() {
  if (!call) return;
  const ended = call;
  call = null;
  clearInterval(ended.ticker);
  if (ended.pc) {
    ended.pc.onicecandidate = null;
    ended.pc.ontrack = null;
    ended.pc.onconnectionstatechange = null;
    ended.pc.close();
  }
  ended.stream?.getTracks().forEach((track) => track.stop());
  callAudio.srcObject = null;
  renderCall();
}

function hangUp() {
  if (!call) return;
  if (call.id) realtime?.emit("call:end", { callId: call.id });
  const message = call.connectedAt ? `통화 종료 · ${formatDuration(Date.now() - call.connectedAt)}` : null;
  cleanupCall();
  if (message) showToast(message);
}

function failCall(owner, message) {
  if (call !== owner) return;
  hangUp();
  showToast(message);
}

async function getMicrophone() {
  if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection !== "function")
    throw new Error("이 환경에서는 음성 통화를 사용할 수 없습니다. 보안 연결(https) 주소로 열어 주세요.");
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true }, video: false });
  } catch (error) {
    if (error?.name === "NotAllowedError") throw new Error("마이크 권한이 거부되어 통화를 할 수 없습니다.");
    if (error?.name === "NotFoundError") throw new Error("사용할 수 있는 마이크가 없습니다.");
    throw new Error("마이크를 열지 못했습니다.");
  }
}

// Acquire the microphone for `owner`; returns false if the call ended meanwhile.
async function prepareMedia(owner) {
  rtcConfig ??= await api("/rtc-config");
  const stream = await getMicrophone();
  if (call !== owner) {
    stream.getTracks().forEach((track) => track.stop());
    return false;
  }
  stream.getAudioTracks().forEach((track) => { track.enabled = !owner.muted; });
  owner.stream = stream;
  return true;
}

function createPeer(owner) {
  const pc = new RTCPeerConnection({ iceServers: rtcConfig?.iceServers ?? [] });
  owner.stream.getTracks().forEach((track) => pc.addTrack(track, owner.stream));
  pc.onicecandidate = (event) => {
    if (call === owner && event.candidate) realtime?.emit("call:signal", { callId: owner.id, candidate: event.candidate.toJSON() });
  };
  pc.ontrack = (event) => {
    callAudio.srcObject = event.streams[0] ?? new MediaStream([event.track]);
    callAudio.play().catch(() => showToast("브라우저가 소리 재생을 막았습니다. 화면을 한 번 눌러 주세요."));
  };
  pc.onconnectionstatechange = () => {
    if (call !== owner) return;
    const state = pc.connectionState;
    if (state === "connected") {
      owner.connectedAt ??= Date.now();
      owner.phase = "active";
      owner.ticker ??= setInterval(renderCall, 1000);
    } else if (state === "disconnected") {
      owner.phase = "unstable";
    } else if (state === "failed") {
      failCall(owner, "음성 연결에 실패했습니다. 서로 다른 네트워크 사이의 통화에는 중계 서버 설정이 필요합니다.");
      return;
    }
    renderCall();
  };
  return pc;
}

async function startCall() {
  const chat = activeChat();
  if (!chat || chat.kind !== "direct") {
    showToast(CALL_START_ERRORS.unsupported);
    return;
  }
  if (call) {
    showToast("이미 통화 중입니다.");
    return;
  }
  if (!realtime?.connected) {
    showToast("서버에 연결된 뒤 다시 시도해 주세요.");
    return;
  }
  const owner = newCall({ conversationId: chat.id, peerName: chat.name, role: "caller", phase: "outgoing" });
  call = owner;
  renderCall();
  try {
    if (!await prepareMedia(owner)) return;
  } catch (error) {
    if (call === owner) cleanupCall();
    showToast(error.message);
    return;
  }
  let result;
  try {
    result = await realtime.timeout(8000).emitWithAck("call:start", { conversationId: chat.id });
  } catch {
    result = { error: "timeout" };
  }
  if (call !== owner) {
    // Hung up before the server answered: release the server-side call too.
    if (result.callId) realtime?.emit("call:end", { callId: result.callId });
    return;
  }
  if (!result.callId) {
    cleanupCall();
    showToast(CALL_START_ERRORS[result.error] ?? "통화를 시작하지 못했습니다.");
    return;
  }
  owner.id = result.callId;
  renderCall();
}

async function acceptCall() {
  const owner = call;
  if (!owner || owner.phase !== "incoming") return;
  owner.phase = "connecting";
  renderCall();
  try {
    if (!await prepareMedia(owner)) return;
  } catch (error) {
    failCall(owner, error.message);
    return;
  }
  let result;
  try {
    result = await realtime.timeout(8000).emitWithAck("call:accept", { callId: owner.id });
  } catch {
    result = { error: "timeout" };
  }
  if (call !== owner) return;
  if (!result.ok) {
    cleanupCall();
    showToast("이미 종료된 통화입니다.");
    return;
  }
  // The caller sends the offer next; the peer connection is ready to answer it.
  owner.pc ??= createPeer(owner);
}

function toggleMute() {
  if (!call) return;
  call.muted = !call.muted;
  call.stream?.getAudioTracks().forEach((track) => { track.enabled = !call.muted; });
  renderCall();
}

function activeChat() {
  return chats.find((chat) => chat.id === activeChatId);
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("visible"), 2400);
}

function renderChats() {
  const query = chatSearch.value.trim().toLocaleLowerCase("ko");
  const visibleChats = chats.filter((chat) => {
    const inFilter = activeFilter === "all"
      || (activeFilter === "unread" && chat.unread > 0)
      || (activeFilter === "saved" && chat.saved);
    const text = `${chat.name} ${chat.preview} ${chat.messages.map((message) => message.body).join(" ")}`.toLocaleLowerCase("ko");
    return inFilter && text.includes(query);
  }).sort((left, right) => Number(Boolean(right.pinned)) - Number(Boolean(left.pinned))
    || String(right.lastMessageAt ?? "").localeCompare(String(left.lastMessageAt ?? "")));

  chatList.replaceChildren();
  if (visibleChats.length === 0) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = query || activeFilter !== "all" ? "일치하는 대화가 없어요" : "아직 대화가 없습니다. 새 대화를 시작해 보세요.";
    chatList.append(empty);
    return;
  }

  visibleChats.forEach((chat, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `chat-item${chat.id === activeChatId ? " selected" : ""}`;
    button.style.setProperty("--item-index", index);
    button.setAttribute("aria-current", String(chat.id === activeChatId));
    button.setAttribute("aria-label", `${chat.name}, ${chat.preview}`);

    const avatar = document.createElement("span");
    avatar.className = "avatar";
    paintAvatar(avatar, chat.name, chat.id, { saved: chat.kind === "self" });
    const copy = document.createElement("span");
    copy.className = "chat-copy";
    const nameLine = document.createElement("span");
    nameLine.className = "chat-name-line";
    const name = document.createElement("strong");
    name.className = "chat-name";
    name.textContent = chat.name;
    const time = document.createElement("span");
    time.className = "chat-time";
    time.textContent = chat.time;
    if (chat.muted) name.classList.add("is-muted");
    nameLine.append(name, time);
    const previewLine = document.createElement("span");
    previewLine.className = "chat-preview-line";
    const preview = document.createElement("span");
    preview.className = "chat-preview";
    preview.textContent = chat.preview;
    previewLine.append(preview);
    if (chat.unread > 0) {
      const badge = document.createElement("span");
      badge.className = `unread-badge${chat.muted ? " is-muted" : ""}`;
      badge.textContent = chat.unread;
      previewLine.append(badge);
    } else if (chat.pinned) {
      const pin = document.createElement("span");
      pin.className = "pin-mark";
      pin.setAttribute("aria-label", "고정됨");
      pin.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3h6l-1 6 4 4H6l4-4Zm3 10v8" /></svg>';
      previewLine.append(pin);
    }
    copy.append(nameLine, previewLine);
    button.append(avatar, copy);
    button.addEventListener("click", () => selectChat(chat.id));
    chatList.append(button);
  });
}

function renderTypingStatus() {
  const chat = activeChat();
  const status = document.querySelector("#person-status");
  if (!chat) return;
  status.textContent = chat.typing ? "입력 중…" : chat.status;
  status.classList.toggle("is-typing", Boolean(chat.typing));
}

function renderThread() {
  const chat = activeChat();
  if (!chat) {
    threadMessages.replaceChildren();
    document.querySelector("#person-name").textContent = "대화를 선택하세요";
    document.querySelector("#person-status").textContent = "";
    document.querySelector("#person-avatar").replaceChildren();
    document.querySelector("#call-button").classList.add("hidden");
    messengerView.classList.add("no-chat");
    return;
  }
  messengerView.classList.remove("no-chat");
  // Calls exist only between the two members of a direct conversation.
  document.querySelector("#call-button").classList.toggle("hidden", chat.kind !== "direct");
  paintAvatar(document.querySelector("#person-avatar"), chat.name, chat.id, { saved: chat.kind === "self" });
  document.querySelector("#person-name").textContent = chat.name;
  renderTypingStatus();
  threadMessages.replaceChildren();

  let previousDay = "";
  chat.messages.forEach((message, index) => {
    const day = formatMessageDay(message.createdAt);
    if (day && day !== previousDay) {
      const marker = document.createElement("div");
      marker.className = "date-marker";
      const label = document.createElement("span");
      label.textContent = day;
      marker.append(label);
      threadMessages.append(marker);
      previousDay = day;
    }
    // Consecutive messages from one sender on one day form a group: the author
    // name opens it, and the tail and avatar close it.
    const previous = chat.messages[index - 1];
    const next = chat.messages[index + 1];
    const sameSender = (other) => other && other.senderId === message.senderId
      && formatMessageDay(other.createdAt) === day;
    const first = !sameSender(previous);
    const last = !sameSender(next);
    const row = document.createElement("article");
    row.className = `thread-message${message.from === "me" ? " mine" : ""}${first ? " is-first" : ""}${last ? " is-last" : ""}`;
    if (chat.group && message.from !== "me") {
      const holder = document.createElement("span");
      holder.className = `message-avatar${last ? "" : " is-spacer"}`;
      if (last) holder.innerHTML = avatarMarkup(message.author, message.senderId);
      row.append(holder);
    }

    row.dataset.messageId = message.id;
    const bubble = document.createElement("div");
    bubble.className = "bubble";
    if (message.author && first) {
      const author = document.createElement("strong");
      author.className = `bubble-author author-c${avatarColor(message.senderId)}`;
      author.textContent = message.author;
      bubble.append(author);
    }
    const text = document.createElement("span");
    text.className = "bubble-text";
    text.textContent = message.body;
    bubble.append(text);
    const meta = document.createElement("span");
    meta.className = "bubble-meta";
    meta.append(document.createTextNode(message.time ?? formatMessageTime(message.createdAt)));
    // Read state comes only from the server's peer read cursor; self chats have no reader.
    if (message.from === "me" && settings.readReceipts && chat.kind !== "self") {
      const read = Boolean(chat.peerReadAt && message.createdAt && message.createdAt <= chat.peerReadAt);
      const mark = document.createElement("span");
      mark.className = "read-mark";
      mark.textContent = read ? "✓✓" : "✓";
      mark.classList.toggle("is-read", read);
      mark.title = read ? "상대가 읽음" : "전송됨";
      meta.append(mark);
    }
    bubble.append(meta);
    row.append(bubble);
    threadMessages.append(row);
  });
  requestAnimationFrame(() => { threadBody.scrollTop = threadBody.scrollHeight; });
}

function renderDetailPanel() {
  const chat = activeChat();
  if (!chat) return;
  const status = chat.muted ? "알림 끔" : "알림 켬";
  const others = (chat.members ?? []).map((member) => ({ name: member.displayName, note: member.email }));
  const memberList = chat.kind === "self"
    ? [{ name: currentUser?.displayName ?? "나", note: "내 계정" }]
    : chat.group
      ? [{ name: currentUser?.displayName ?? "나", note: "내 계정" }, ...others]
      : others;
  detailPanel.innerHTML = `
    <header class="detail-header"><button class="panel-close" id="detail-close" type="button" aria-label="정보 닫기">×</button><h2>${chat.group ? "그룹 정보" : "사용자 정보"}</h2></header>
    <div class="detail-profile">${avatarMarkup(chat.name, chat.id, { saved: chat.kind === "self", extraClass: "avatar-xl" })}<strong>${safeText(chat.name)}</strong><span>${safeText(chat.status)}</span></div>
    <div class="detail-actions"><button type="button" data-detail-action="pin" class="${chat.pinned ? "active" : ""}"><span>⌑</span>${chat.pinned ? "상단 고정됨" : "대화 고정"}</button><button type="button" data-detail-action="mute" class="${chat.muted ? "active" : ""}"><span>◖</span>${status}</button></div>
    <section class="detail-section"><div class="detail-section-heading"><h3>${chat.group ? "멤버" : "연락처"}</h3><span>${memberList.length}</span></div><div class="member-list">${memberList.map((member, index) => `<div class="member-row">${avatarMarkup(member.name, member.note, { extraClass: "avatar-sm" })}<span><strong>${safeText(member.name ?? "")}</strong><small>${safeText(member.note ?? "")}</small></span></div>`).join("")}</div></section>
    <section class="detail-section"><div class="detail-section-heading"><h3>공유 항목</h3></div><p class="workspace-disclaimer">파일·미디어 전송은 아직 지원하지 않습니다. 메시지는 텍스트만 저장됩니다.</p></section>
    <section class="detail-note"><span class="detail-note-icon">i</span><span><strong>대화 저장 정보</strong><small>이 대화와 메시지는 서버 데이터베이스에 저장됩니다.</small></span></section>`;
  detailPanel.classList.add("is-open");
  detailPanel.setAttribute("aria-hidden", "false");
}

function closeDetailPanel() {
  detailPanel.classList.remove("is-open");
  detailPanel.setAttribute("aria-hidden", "true");
}

function settingsNavigation() {
  const sections = [
    ["profile", "프로필", "◉"],
    ["notifications", "알림", "◌"],
    ["privacy", "개인정보", "◇"],
    ["appearance", "화면", "◐"],
    ["security", "보안", "⛨"],
    ["storage", "데이터", "▤"],
  ];
  return sections.map(([key, label, icon]) => `<button class="settings-nav-item${activeSettingsSection === key ? " active" : ""}" type="button" data-settings-section="${key}" aria-current="${activeSettingsSection === key}"><span>${icon}</span>${label}<b>→</b></button>`).join("");
}

function settingsSectionMarkup() {
  if (activeSettingsSection === "profile") return `
    <header class="settings-section-header"><span class="section-kicker">YOUR IDENTITY</span><h2>프로필</h2><p>계정 표시 이름은 서버에, 소개 문구는 브라우저에 저장합니다.</p></header>
    <form id="profile-settings-form" class="settings-form"><div class="profile-preview">${avatarMarkup(currentUser?.displayName ?? settings.displayName, currentUser?.id, { extraClass: "avatar-lg" }).replace("<span ", '<span id="settings-profile-image" ')}<span><strong id="settings-profile-preview">${safeText(currentUser?.displayName ?? settings.displayName)}</strong><small>${safeText(currentUser?.email ?? "로그인 필요")}</small></span><button type="button" class="quiet-button" data-profile-avatar>사진 변경</button><input id="profile-avatar-file" type="file" accept="image/*" hidden/></div><label class="field-label" for="settings-display-name">표시 이름</label><input class="settings-input" id="settings-display-name" name="displayName" maxlength="32" value="${safeText(currentUser?.displayName ?? settings.displayName)}"/><label class="field-label" for="settings-bio">소개</label><textarea class="settings-input settings-textarea" id="settings-bio" name="bio" maxlength="100">${safeText(settings.bio)}</textarea><div class="form-footer"><small>이름은 계정 데이터베이스, 소개는 이 브라우저에 저장됩니다.</small><button class="save-button" type="submit">변경 저장 <span>→</span></button></div></form>`;
  if (activeSettingsSection === "notifications") return `
    <header class="settings-section-header"><span class="section-kicker">PREFERENCES</span><h2>알림</h2><p>샘플 인터페이스에 표시할 알림 기본값을 설정합니다. 실제 알림은 전송되지 않습니다.</p></header>
    <div class="settings-options"><label class="setting-row"><span><strong>개인 대화</strong><small>샘플 개인 대화의 알림 표시</small></span><input type="checkbox" data-setting="notifyMessages" ${settings.notifyMessages ? "checked" : ""}/><i class="switch-track"></i></label><label class="setting-row"><span><strong>그룹 대화</strong><small>그룹 대화의 알림 표시</small></span><input type="checkbox" data-setting="notifyGroups" ${settings.notifyGroups ? "checked" : ""}/><i class="switch-track"></i></label><label class="setting-row"><span><strong>알림 소리</strong><small>미리보기용 소리 설정 상태</small></span><input type="checkbox" data-setting="notifySound" ${settings.notifySound ? "checked" : ""}/><i class="switch-track"></i></label></div><div class="settings-footnote"><span>i</span> 브라우저 알림 권한을 요청하거나 소리를 재생하지 않습니다.</div>`;
  if (activeSettingsSection === "privacy") return `
    <header class="settings-section-header"><span class="section-kicker">VISIBILITY</span><h2>개인정보</h2><p>샘플 프로필의 가시성 표시를 설정합니다. 실제 계정 상태에는 영향을 주지 않습니다.</p></header>
    <div class="settings-options"><label class="setting-row"><span><strong>온라인 표시</strong><small>프로필에 활동 중 상태 표시</small></span><input type="checkbox" data-setting="showOnline" ${settings.showOnline ? "checked" : ""}/><i class="switch-track"></i></label><label class="setting-row"><span><strong>읽음 표시</strong><small>내 메시지 옆 확인 표시</small></span><input type="checkbox" data-setting="readReceipts" ${settings.readReceipts ? "checked" : ""}/><i class="switch-track"></i></label><label class="setting-row select-setting"><span><strong>마지막 활동</strong><small>샘플 프로필에 사용할 표시 범위</small></span><select class="settings-select" data-setting="lastSeen"><option value="everyone" ${settings.lastSeen !== "nobody" ? "selected" : ""}>모든 사람</option><option value="nobody" ${settings.lastSeen === "nobody" ? "selected" : ""}>표시 안 함</option></select></label></div><div class="settings-footnote"><span>i</span> 이 화면은 네트워크 요청이나 실제 개인정보 변경을 수행하지 않습니다.</div>`;
  if (activeSettingsSection === "security") return `
    <header class="settings-section-header"><span class="section-kicker">ACCOUNT SECURITY</span><h2>보안</h2><p>간편번호, 로그인한 기기와 계정 상태를 관리합니다.</p></header><div id="pass-security"></div>`;
  if (activeSettingsSection === "appearance") return `
    <header class="settings-section-header"><span class="section-kicker">YOUR WORKSPACE</span><h2>화면</h2><p>색상과 목록 밀도를 조정합니다. 테마 선택은 로컬에 보존됩니다.</p></header>
    <div class="settings-options"><div class="setting-row accent-row"><span><strong>강조 색상</strong><small>선택 상태와 주요 동작에 사용</small></span><div class="accent-options"><button class="accent-swatch accent-blue${settings.accent === "blue" ? " selected" : ""}" type="button" data-accent="blue" aria-label="파랑 강조색" aria-pressed="${settings.accent === "blue"}"></button><button class="accent-swatch accent-coral${settings.accent === "coral" ? " selected" : ""}" type="button" data-accent="coral" aria-label="산호 강조색" aria-pressed="${settings.accent === "coral"}"></button><button class="accent-swatch accent-olive${settings.accent === "olive" ? " selected" : ""}" type="button" data-accent="olive" aria-label="올리브 강조색" aria-pressed="${settings.accent === "olive"}"></button></div></div><label class="setting-row"><span><strong>촘촘한 대화 목록</strong><small>대화 행 간격을 줄여 한 번에 더 많이 보기</small></span><input type="checkbox" data-setting="compactList" ${settings.compactList ? "checked" : ""}/><i class="switch-track"></i></label><div class="setting-row"><span><strong>색상 모드</strong><small>현재 브라우저에 저장된 테마</small></span><button class="outline-action small-outline" id="settings-theme-toggle" type="button">${document.body.dataset.theme === "dark" ? "라이트 모드" : "다크 모드"}</button></div></div>`;
  return `
    <header class="settings-section-header"><span class="section-kicker">SERVER + BROWSER</span><h2>데이터와 저장</h2><p>메시지·계정은 이 서버의 데이터베이스 파일에 저장됩니다.</p></header>
    <div class="data-summary"><div class="data-summary-icon">▤</div><div><strong>서버 데이터베이스</strong><small>사용자, 세션, 대화, 메시지 영구 저장</small></div><span class="local-chip">서버측</span></div><div class="storage-meter"><div><span>브라우저 표시 설정</span><strong>${new TextEncoder().encode(JSON.stringify(settings)).length} 바이트</strong></div><i><b style="width:12%"></b></i><small>테마/알림 표시 기본값과 소개 문구는 현재 브라우저에 보관됩니다.</small></div><div class="settings-footnote"><span>i</span> 계정 이메일 검증과 비밀번호 재설정 메일은 메일 공급자를 설정한 뒤 활성화해야 합니다.</div><button class="danger-action" id="reset-settings" type="button">브라우저 표시 설정 초기화</button>`;
}

function renderWorkspaceView(view) {
  activeView = view;
  messengerView.dataset.view = view;
  closeDetailPanel();
  // Connect-pass screens (js/pass/features.js) share this header and container.
  const passView = window.PassViews?.[view];
  if (passView) {
    workspaceView.innerHTML = `<header class="workspace-header"><button class="workspace-back" type="button" aria-label="대화 목록으로 돌아가기">${backIcon}</button><div><h1>${safeText(passView.title)}</h1><p>${safeText(passView.subtitle)}</p></div></header><div class="monitor-content pass-view"></div>`;
    workspaceView.scrollTop = 0;
    wireWorkspaceControls();
    passView.mount(workspaceView.querySelector(".pass-view"));
    return;
  }
  const viewContent = view === "settings"
      ? `<header class="workspace-header"><button class="workspace-back" type="button" aria-label="대화 목록으로 돌아가기">${backIcon}</button><div><span class="section-kicker">PREFERENCES / LOCAL</span><h1>설정</h1><p>앱 화면과 이 브라우저의 표시 옵션을 관리합니다.</p></div><span class="settings-state"><i></i>저장됨</span></header><div class="settings-layout"><nav class="settings-nav" aria-label="설정 분류">${settingsNavigation()}</nav><section class="settings-content">${settingsSectionMarkup()}</section></div>`
      : view === "contacts"
        ? `<header class="workspace-header"><button class="workspace-back" type="button" aria-label="대화 목록으로 돌아가기">${backIcon}</button><div><span class="section-kicker">DIRECT CONVERSATIONS</span><h1>연락처</h1><p>1:1 대화를 나눈 가입자만 표시합니다.</p></div><span class="count-chip">${chats.filter((chat) => chat.kind === "direct").length}명</span></header><div class="contacts-grid">${chats.filter((chat) => chat.kind === "direct").map((chat) => `<button class="contact-card" type="button" data-contact-chat="${safeText(chat.id)}">${avatarMarkup(chat.name, chat.id)}<span><strong>${safeText(chat.name)}</strong><small>${safeText(chat.status)}</small></span><b>열기 →</b></button>`).join("")}</div><p class="workspace-disclaimer">휴대폰 연락처는 아래에서 직접 허용했을 때만 읽고, 번호는 해시로만 저장합니다.</p><div id="pass-contact-sync"></div><div id="pass-kakao-friends"></div>`
        : `<header class="workspace-header"><button class="workspace-back" type="button" aria-label="대화 목록으로 돌아가기">${backIcon}</button><div><span class="section-kicker">SAVED</span><h1>저장 항목</h1><p>나에게 보내기 대화를 모았습니다.</p></div><span class="count-chip">${chats.filter((chat) => chat.saved).length}</span></header><div class="saved-list">${chats.filter((chat) => chat.saved).map((chat) => `<button class="saved-row" type="button" data-contact-chat="${safeText(chat.id)}">${avatarMarkup(chat.name, chat.id, { saved: chat.kind === "self" })}<span><strong>${safeText(chat.name)}</strong><small>${safeText(chat.preview)}</small></span><b>${safeText(chat.time)}　→</b></button>`).join("")}</div>`;
  workspaceView.innerHTML = viewContent;
  workspaceView.scrollTop = 0;
  wireWorkspaceControls();
}

function wireWorkspaceControls() {
  const securityMount = workspaceView.querySelector("#pass-security");
  if (securityMount) window.PassViews?.mountSecurity(securityMount);
  const syncMount = workspaceView.querySelector("#pass-contact-sync");
  if (syncMount) window.PassViews?.mountContactSync(syncMount);
  const kakaoMount = workspaceView.querySelector("#pass-kakao-friends");
  if (kakaoMount) window.PassViews?.mountKakaoFriends?.(kakaoMount);
  workspaceView.querySelectorAll(".workspace-back").forEach((button) => button.addEventListener("click", () => setActiveView("chats")));
  workspaceView.querySelectorAll("[data-settings-section]").forEach((button) => button.addEventListener("click", () => {
    activeSettingsSection = button.dataset.settingsSection;
    renderWorkspaceView("settings");
  }));
  workspaceView.querySelectorAll("[data-contact-chat]").forEach((button) => button.addEventListener("click", () => {
    setActiveView("chats");
    selectChat(button.dataset.contactChat);
  }));
  const profileForm = workspaceView.querySelector("#profile-settings-form");
  workspaceView.querySelector("[data-profile-avatar]")?.addEventListener("click", () => workspaceView.querySelector("#profile-avatar-file").click());
  workspaceView.querySelector("#profile-avatar-file")?.addEventListener("change", async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !file.type.startsWith("image/")) return;
    try {
      currentUser = await api("/users/me", { method: "PATCH", body: { avatar: await resizeImageToDataUrl(file, 320) } });
      updateProfileLabel();
      renderWorkspaceView("settings");
      showToast("프로필 사진을 저장했습니다.");
    } catch (error) {
      showToast(error.message);
    }
  });
  profileForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(profileForm);
    const displayName = String(formData.get("displayName") ?? "").trim().slice(0, 32);
    try {
      const result = await api("/auth/profile", { method: "PATCH", body: { displayName } });
      currentUser = result.user;
      settings.bio = String(formData.get("bio") ?? "").trim().slice(0, 100);
      saveSettings();
      updateProfileLabel();
      showToast("프로필 설정을 저장했습니다.");
      renderWorkspaceView("settings");
    } catch (error) {
      showToast(error.message);
    }
  });
  workspaceView.querySelectorAll("[data-setting]").forEach((control) => control.addEventListener("change", () => {
    const key = control.dataset.setting;
    settings[key] = control.type === "checkbox" ? control.checked : control.value;
    saveSettings();
    applySettings();
    showToast("설정을 저장했습니다.");
  }));
  workspaceView.querySelectorAll("[data-accent]").forEach((button) => button.addEventListener("click", () => {
    settings.accent = button.dataset.accent;
    saveSettings();
    applySettings();
    renderWorkspaceView("settings");
  }));
  workspaceView.querySelector("#settings-theme-toggle")?.addEventListener("click", toggleTheme);
  workspaceView.querySelector("#reset-settings")?.addEventListener("click", () => {
    settings = { ...defaultSettings };
    saveSettings();
    applySettings();
    document.body.dataset.theme = "light";
    try { localStorage.setItem("gpass-theme", "light"); } catch { /* Browser storage may be disabled. */ }
    document.querySelectorAll("#theme-button, #inbox-theme-button").forEach((button) => {
      button.setAttribute("aria-label", "다크 모드로 전환");
      button.title = "다크 모드";
    });
    renderWorkspaceView("settings");
    showToast("기본 설정으로 되돌렸습니다.");
  });
}

// Shrinks an image file to a JPEG data URL small enough for the API's 256 KB image limit.
async function resizeImageToDataUrl(file, maxSide = 640) {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const quality of [0.85, 0.7, 0.55, 0.4]) {
    const url = canvas.toDataURL("image/jpeg", quality);
    if (url.length <= 340_000) return url;
  }
  throw new Error("이미지가 너무 큽니다. 더 작은 사진을 골라 주세요.");
}

function paintAccountPhoto() {
  if (!currentUser?.avatar) return;
  document.querySelectorAll("#rail-avatar, #settings-profile-image").forEach((avatar) => {
    avatar.textContent = "";
    avatar.style.backgroundImage = `url("${currentUser.avatar}")`;
  });
}

function updateProfileLabel() {
  const displayName = currentUser?.displayName ?? settings.displayName;
  const label = document.querySelector("#rail-profile-name");
  if (label) label.textContent = displayName;
  paintAvatar(document.querySelector("#rail-avatar"), displayName, currentUser?.id);
  paintAccountPhoto();
}

function applySettings() {
  document.body.dataset.accent = settings.accent;
  document.body.classList.toggle("compact-list", settings.compactList);
  updateProfileLabel();
}

function setActiveView(view) {
  activeView = view;
  messengerView.dataset.view = view;
  messengerView.classList.remove("thread-open");
  document.querySelectorAll(".rail-button[data-view]").forEach((button) => {
    const selected = button.dataset.view === view;
    button.classList.toggle("selected", selected);
    button.setAttribute("aria-current", String(selected));
  });
  closeDetailPanel();
  if (view === "chats") {
    renderChats();
    renderThread();
    if (activeChat()?.unread > 0) {
      activeChat().unread = 0;
      updateCounters();
      renderChats();
      markActiveChatRead();
    }
    return;
  }
  if (view === "settings") renderWorkspaceView("settings");
  else renderWorkspaceView(view);
}

function handleDetailAction(action) {
  const chat = activeChat();
  if (action === "pin") {
    chat.pinned = !chat.pinned;
    renderChats();
    renderDetailPanel();
  } else if (action === "mute") {
    chat.muted = !chat.muted;
    renderDetailPanel();
  }
}

async function selectChat(id, { markRead = true } = {}) {
  if (!id) return;
  activeChatId = id;
  const chat = activeChat();
  if (!chat) return;
  chat.unread = 0;
  activeView = "chats";
  messengerView.dataset.view = "chats";
  messengerView.classList.add("thread-open");
  closeDetailPanel();
  realtime?.emit("conversation:join", id);
  renderChats();
  try {
    const result = await api(`/conversations/${encodeURIComponent(id)}/messages?limit=100`);
    if (id !== activeChatId) return;
    chat.messages = result.messages.map((message) => toThreadMessage(chat, message));
    renderThread();
    if (markRead) {
      await api(`/conversations/${encodeURIComponent(id)}/read`, { method: "POST", body: {} });
      updateCounters();
    }
  } catch (error) {
    showToast(error.message);
  }
}

async function enterMessenger() {
  if (!currentUser) return;
  updateProfileLabel();
  loginView.classList.add("hidden");
  messengerView.classList.remove("hidden");
  connectRealtime();
  const startedView = messengerView.dataset.view;
  try {
    await refreshConversations();
    // 대화 목록을 불러오는 사이 사용자가 메뉴에서 다른 화면을 골랐으면 그 화면을 그대로 둔다.
    if (messengerView.dataset.view !== startedView) return;
    if (activeChatId) await selectChat(activeChatId);
    else setActiveView("chats");
  } catch (error) {
    showToast(error.message);
  }
}

// 로그인 화면 모드(g-pass.site 운영본과 같은 인증): 모드마다 보일 입력칸과 순서, 필수 여부.
// identifier = 이메일 또는 휴대폰 번호(account-email 칸을 함께 쓴다).
const AUTH_MODES = {
  login: {
    fields: ["identifier", "password"], submit: "로그인", title: "다시 만나서 반가워요.",
    subtitle: "이메일이나 휴대폰 번호로 로그인하거나 계정을 만드세요.", password: "비밀번호", autocomplete: "current-password",
  },
  register: {
    fields: ["name", "phone", "otp", "email", "password"], optional: ["name", "email"], code: "phone", submit: "계정 만들기", title: "새 계정을 만들어 보세요.",
    subtitle: "휴대폰 문자 인증 후 비밀번호로 가입합니다. 이메일은 선택입니다.", password: "비밀번호 (영문+숫자 8자 이상)", autocomplete: "new-password",
    email: "이메일 (선택)",
  },
  otp: {
    fields: ["identifier", "otp"], code: "identifier", submit: "인증번호로 로그인", title: "인증번호로 로그인하세요.",
    subtitle: "가입한 이메일이나 휴대폰 번호로 받은 6자리 인증번호를 입력하세요.",
  },
  pin: {
    fields: ["pin"], submit: "간편번호로 로그인", title: "간편번호로 로그인하세요.",
    subtitle: "이 브라우저에 등록한 6자리 간편번호를 입력하세요.",
  },
  reset: {
    fields: ["email", "otp", "password"], code: "email", submit: "비밀번호 변경", title: "비밀번호를 다시 설정해요.",
    subtitle: "가입한 이메일로 받은 인증번호를 확인한 뒤 새 비밀번호를 정합니다.", password: "새 비밀번호 (영문+숫자 8자 이상)", autocomplete: "new-password",
    email: "가입한 이메일",
  },
};
let authMode = "login";

// 간편번호 로그인과 refresh 토큰 묶음에 쓰는 브라우저별 고정 기기 id.
// 예전 g-pass.site 화면이 쓰던 pass_device_id가 있으면 그대로 이어서 쓴다(등록한 간편번호 유지).
function deviceId() {
  try {
    let id = localStorage.getItem("gpass-device-id") || localStorage.getItem("pass_device_id");
    if (!id) id = `web-${crypto.randomUUID()}`;
    localStorage.setItem("gpass-device-id", id);
    return id;
  } catch {
    return undefined;
  }
}

function selectAuthMode(mode) {
  authMode = mode;
  const config = AUTH_MODES[mode];
  document.querySelectorAll(".auth-tab[data-mode]").forEach((tab) => {
    const selected = tab.dataset.mode === mode;
    tab.classList.toggle("active", selected);
    tab.setAttribute("aria-selected", String(selected));
  });
  const fieldOf = (name) => (name === "identifier" ? "email" : name);
  const shownFields = config.fields.map(fieldOf);
  for (const field of ["name", "email", "otp", "phone", "password", "pin"]) {
    const shown = shownFields.includes(field);
    document.querySelector(`#account-${field}-field`).classList.toggle("hidden", !shown);
    document.querySelector(`#account-${field}`).required = shown && !(config.optional ?? []).includes(field);
  }
  // 모드에 맞는 순서로 칸을 놓는다(같은 칸을 다시 배치할 뿐 모양은 그대로).
  const errorBox = document.querySelector("#account-error");
  for (const field of shownFields) errorBox.before(document.querySelector(`#account-${field}-field`));
  const email = document.querySelector("#account-email");
  const identifier = config.fields.includes("identifier");
  email.type = identifier ? "text" : "email";
  email.autocomplete = identifier ? "username" : "email";
  document.querySelector("#account-email-label").textContent = identifier ? "이메일 또는 휴대폰 번호" : config.email ?? "이메일";
  const emailCode = ["identifier", "email"].includes(config.code);
  document.querySelector("#otp-request").classList.toggle("hidden", !emailCode);
  document.querySelector("#account-email-field").classList.toggle("has-action", emailCode);
  document.querySelector("#phone-otp-request").classList.toggle("hidden", config.code !== "phone");
  document.querySelector("#account-otp-label").textContent = config.code === "phone" ? "문자 인증번호 6자리" : "인증번호 6자리";
  if (config.password) {
    document.querySelector("#account-password-label").textContent = config.password;
    document.querySelector("#account-password").autocomplete = config.autocomplete;
  }
  document.querySelector("#account-submit").textContent = config.submit;
  document.querySelector("#login-title").innerHTML = config.title;
  document.querySelector("#login-subtitle").textContent = config.subtitle;
  errorBox.textContent = "";
}

// 인증번호 요청: 가입은 문자, 인증번호 로그인은 입력값에 따라 이메일/문자, 비밀번호 재설정은 이메일.
async function requestAuthCode(event) {
  const config = AUTH_MODES[authMode];
  const errorBox = document.querySelector("#account-error");
  const phone = document.querySelector("#account-phone").value.trim();
  const email = document.querySelector("#account-email").value.trim();
  let body;
  if (config.code === "phone") {
    if (!/^[0-9+\-\s]{9,20}$/u.test(phone)) { errorBox.textContent = "휴대폰 번호를 먼저 입력해 주세요."; return; }
    body = { channel: "sms", target: phone, purpose: "register" };
  } else if (config.code === "identifier") {
    if (!email) { errorBox.textContent = "이메일이나 휴대폰 번호를 먼저 입력해 주세요."; return; }
    body = { channel: email.includes("@") ? "email" : "sms", target: email, purpose: "login" };
  } else {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) { errorBox.textContent = "이메일을 먼저 입력해 주세요."; return; }
    body = { channel: "email", target: email, purpose: "reset_password" };
  }
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const result = await api("/auth/otp/request", { method: "POST", body });
    errorBox.textContent = "";
    document.querySelector("#account-otp").focus();
    // 발송 공급자가 없는 서버만 인증번호를 돌려준다.
    showToast(result.demoCode ? `인증번호: ${result.demoCode} (발송 공급자 미연결)` : "인증번호를 보냈습니다. 가입된 계정이면 곧 도착합니다.");
  } catch (error) {
    errorBox.textContent = error.message;
  } finally {
    setTimeout(() => { button.disabled = false; }, 30_000);
  }
}

// 카카오·구글: 운영 키가 있으면 버튼을 보이고, 인가 후 /login.html에서 로그인을 마친다.
// 키가 없는 개발 서버(localhost)에서는 데모 계정으로 바로 로그인한다.
const localHost = ["localhost", "127.0.0.1"].includes(location.hostname);
async function setupSocialLogin() {
  const redirectUri = `${location.origin}/login.html`;
  let shown = 0;
  for (const provider of ["kakao", "google"]) {
    const button = document.querySelector(`[data-social="${provider}"]`);
    try {
      const result = await api(`/auth/${provider}/url?redirectUri=${encodeURIComponent(redirectUri)}`);
      if (!result.configured && !localHost) continue;
      button.classList.remove("hidden");
      shown += 1;
      button.addEventListener("click", async () => {
        if (result.configured) { location.href = result.url; return; }
        try {
          const login = await api(`/auth/${provider}`, { method: "POST", body: { code: "demo", deviceId: deviceId() } });
          currentUser = login.user;
          await enterMessenger();
        } catch (error) {
          document.querySelector("#account-error").textContent = error.message;
        }
      });
    } catch { /* 소셜 로그인 설정을 읽지 못하면 버튼을 숨긴 채 둔다. */ }
  }
  document.querySelector("#social-login").classList.toggle("hidden", shown === 0);
}

// 예전 g-pass.site 화면이 브라우저에 남긴 refresh 토큰(pass_tokens)이 있으면 한 번 갱신해 세션 쿠키로 바꾼다.
async function adoptLegacyTokens() {
  let stored = null;
  for (const storage of [localStorage, sessionStorage]) {
    try {
      const raw = storage.getItem("pass_tokens");
      if (raw) { stored = JSON.parse(raw); storage.removeItem("pass_tokens"); }
    } catch { /* 저장소를 쓸 수 없으면 건너뛴다. */ }
  }
  if (!stored?.refreshToken) return false;
  try {
    const result = await api("/auth/refresh", { method: "POST", body: { refreshToken: stored.refreshToken, deviceId: deviceId() } });
    return Boolean(result.ok);
  } catch {
    return false;
  }
}

// 카카오·구글 로그인을 취소했거나 실패하면 /login.html이 /?login_error=<코드>로 보낸다.
const SOCIAL_ERRORS = { access_denied: "로그인을 취소했습니다.", consent_required: "필요한 동의를 하지 않아 로그인하지 못했습니다." };
function showSocialLoginError() {
  const params = new URLSearchParams(location.search);
  const code = params.get("login_error");
  if (!code) return;
  try { history.replaceState({}, document.title, location.pathname); } catch { /* 주소 정리는 실패해도 된다 */ }
  document.querySelector("#account-error").textContent = `소셜 로그인을 마치지 못했습니다. ${SOCIAL_ERRORS[code] ?? `(${code.slice(0, 40)})`}`;
}

async function restoreAccountSession() {
  showSocialLoginError();
  try {
    await adoptLegacyTokens();
    const result = await api("/auth/me");
    if (!result.user) {
      document.querySelector("#connection-label").textContent = "로그인 필요";
      return;
    }
    currentUser = result.user;
    updateProfileLabel();
    await enterMessenger();
  } catch (error) {
    document.querySelector("#connection-label").textContent = "로그인 필요";
    if (error.status !== 401) showToast(error.message);
  }
}

function toggleTheme() {
  const dark = document.body.dataset.theme !== "dark";
  document.body.dataset.theme = dark ? "dark" : "light";
  document.querySelectorAll("#theme-button, #inbox-theme-button").forEach((button) => {
    button.setAttribute("aria-label", dark ? "라이트 모드로 전환" : "다크 모드로 전환");
    button.title = dark ? "라이트 모드" : "다크 모드";
  });
  try { localStorage.setItem("gpass-theme", dark ? "dark" : "light"); } catch { /* Browser storage may be disabled. */ }
  if (activeView === "settings") renderWorkspaceView("settings");
}

async function sendMessage(value) {
  const chat = activeChat();
  const message = value.trim();
  if (!message || !chat) return false;
  try {
    const result = await api(`/conversations/${encodeURIComponent(chat.id)}/messages`, {
      method: "POST",
      body: { body: message },
    });
    receiveMessage(result.message);
    return true;
  } catch (error) {
    showToast(error.message);
    return false;
  }
}

function toThreadMessage(chat, message) {
  const isMine = message.senderId === currentUser?.id;
  return {
    id: message.id,
    senderId: message.senderId,
    from: isMine ? "me" : "them",
    author: isMine || !chat.group ? undefined : message.senderName,
    body: message.body,
    createdAt: message.createdAt,
    time: formatMessageTime(message.createdAt),
  };
}

function receiveMessage(message) {
  let chat = chats.find((item) => item.id === message.conversationId);
  if (!chat) {
    refreshConversations().catch(() => {});
    return;
  }
  if (chat.messages.some((item) => item.id === message.id)) return;
  const isMine = message.senderId === currentUser?.id;
  const visible = activeChatId === chat.id && activeView === "chats" && !document.hidden;
  chat.messages.push(toThreadMessage(chat, message));
  chat.preview = message.body;
  chat.lastMessageAt = message.createdAt;
  chat.time = formatMessageTime(message.createdAt);
  if (!isMine && visible) markActiveChatRead();
  else if (!isMine) chat.unread += 1;
  updateCounters();
  renderChats();
  if (activeChatId === chat.id && activeView === "chats") renderThread();
}

document.addEventListener("visibilitychange", () => {
  const chat = activeChat();
  if (document.hidden || !chat || activeView !== "chats" || chat.unread === 0) return;
  chat.unread = 0;
  updateCounters();
  renderChats();
  markActiveChatRead();
});

applySettings();
renderChats();
renderThread();

document.querySelectorAll(".auth-tab[data-mode]").forEach((tab) => tab.addEventListener("click", () => selectAuthMode(tab.dataset.mode)));
selectAuthMode("login");
setupSocialLogin();
document.querySelector("#otp-request").addEventListener("click", requestAuthCode);
document.querySelector("#phone-otp-request").addEventListener("click", requestAuthCode);
document.querySelector("#account-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = new FormData(form);
  const field = (name) => String(data.get(name) ?? "").trim();
  const errorBox = document.querySelector("#account-error");
  const submitButton = document.querySelector("#account-submit");
  errorBox.textContent = "";
  submitButton.disabled = true;
  try {
    const email = field("email");
    const password = String(data.get("password") ?? "");
    let result;
    if (authMode === "pin") {
      result = await api("/auth/login/pin", { method: "POST", body: { deviceId: deviceId(), pin: field("pin") } });
    } else if (authMode === "otp") {
      result = await api("/auth/login/otp", { method: "POST", body: { email, code: field("otp"), deviceId: deviceId() } });
    } else if (authMode === "reset") {
      await api("/auth/password/reset", { method: "POST", body: { email, otp: field("otp"), password } });
      showToast("비밀번호를 바꿨습니다. 새 비밀번호로 로그인하세요.");
      selectAuthMode("login");
      return;
    } else if (authMode === "register") {
      const phone = field("phone");
      const name = field("displayName");
      await api("/auth/signup", { method: "POST", body: { phone, password, otp: field("otp"), ...(email ? { email } : {}), ...(name ? { name } : {}) } });
      result = await api("/auth/login/password", { method: "POST", body: { email: email || phone, password, deviceId: deviceId() } });
    } else {
      result = await api("/auth/login/password", { method: "POST", body: { email, password, deviceId: deviceId() } });
    }
    // 브라우저는 HttpOnly 세션 쿠키로 로그인을 유지한다. 응답의 JWT는 저장하지 않는다.
    currentUser = result.user;
    form.reset();
    await enterMessenger();
  } catch (error) {
    errorBox.textContent = error.message;
  } finally {
    submitButton.disabled = false;
  }
});
document.querySelectorAll(".rail-button[data-view]").forEach((button) => button.addEventListener("click", () => setActiveView(button.dataset.view)));
document.querySelector("#details-toggle").addEventListener("click", renderDetailPanel);
detailPanel.addEventListener("click", (event) => {
  if (event.target.closest("#detail-close")) closeDetailPanel();
  const actionButton = event.target.closest("[data-detail-action]");
  if (actionButton) handleDetailAction(actionButton.dataset.detailAction);
});
document.querySelector("#new-conversation-open").addEventListener("click", () => {
  document.querySelector("#new-conversation-error").textContent = "";
  document.querySelector("#new-conversation-dialog").showModal();
  document.querySelector("#new-member-emails").focus();
});
document.querySelector("#new-conversation-close").addEventListener("click", () => document.querySelector("#new-conversation-dialog").close());
document.querySelector("#new-conversation-cancel").addEventListener("click", () => document.querySelector("#new-conversation-dialog").close());
document.querySelector("#new-member-emails").addEventListener("input", (event) => {
  const group = event.target.value.includes(",");
  document.querySelector("#new-group-title-label").classList.toggle("hidden", !group);
  document.querySelector("#new-group-title").classList.toggle("hidden", !group);
});
document.querySelector("#new-conversation-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const error = document.querySelector("#new-conversation-error");
  const memberEmails = [...new Set(document.querySelector("#new-member-emails").value.split(",").map((email) => email.trim()).filter(Boolean))];
  try {
    const result = await api("/conversations", {
      method: "POST",
      body: { memberEmails, title: document.querySelector("#new-group-title").value.trim() },
    });
    await refreshConversations();
    document.querySelector("#new-conversation-dialog").close();
    await selectChat(result.conversation.id);
  } catch (cause) {
    error.textContent = cause.message;
  }
});

document.querySelector("#message-composer").addEventListener("submit", async (event) => {
  event.preventDefault();
  const sent = await sendMessage(messageInput.value);
  emitTyping(false);
  if (sent) {
    messageInput.value = "";
    messageInput.style.height = "auto";
  }
});
messageInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    document.querySelector("#message-composer").requestSubmit();
  }
});
let typingSent = false;
let typingStopTimer;
function emitTyping(isTyping) {
  const chat = activeChat();
  if (!chat || chat.kind === "self" || !realtime?.connected || typingSent === isTyping) return;
  typingSent = isTyping;
  realtime.emit("typing", { conversationId: chat.id, isTyping });
}
messageInput.addEventListener("input", () => {
  emitTyping(messageInput.value.trim().length > 0);
  clearTimeout(typingStopTimer);
  typingStopTimer = setTimeout(() => emitTyping(false), 3000);
});
messageInput.addEventListener("blur", () => emitTyping(false));
threadMessages.addEventListener("contextmenu", (event) => {
  const row = event.target.closest(".thread-message.mine");
  if (!row?.dataset.messageId) return;
  event.preventDefault();
  const dialog = document.querySelector("#message-delete-dialog");
  dialog.dataset.messageId = row.dataset.messageId;
  dialog.showModal();
});
document.querySelector("#message-delete-cancel").addEventListener("click", () => document.querySelector("#message-delete-dialog").close());
document.querySelector("#message-delete-confirm").addEventListener("click", async () => {
  const dialog = document.querySelector("#message-delete-dialog");
  dialog.close();
  try {
    await api(`/chat/messages/${encodeURIComponent(dialog.dataset.messageId)}`, { method: "DELETE" });
    showToast("메시지를 삭제했습니다.");
  } catch (error) {
    showToast(error.message);
  }
});
messageInput.addEventListener("input", () => {
  messageInput.style.height = "auto";
  messageInput.style.height = `${Math.min(messageInput.scrollHeight, 100)}px`;
});

chatSearch.addEventListener("input", renderChats);
document.querySelectorAll(".inbox-tab").forEach((tab) => tab.addEventListener("click", () => {
  activeFilter = tab.dataset.filter;
  document.querySelectorAll(".inbox-tab").forEach((item) => {
    const selected = item === tab;
    item.classList.toggle("active", selected);
    item.setAttribute("aria-pressed", String(selected));
  });
  renderChats();
}));
document.querySelector("#mobile-back").addEventListener("click", () => messengerView.classList.remove("thread-open"));
document.querySelector("#thread-search").addEventListener("click", () => {
  messengerView.classList.remove("thread-open");
  chatSearch.focus();
});
document.querySelector("#attachment-button").addEventListener("click", () => document.querySelector("#attachment-input").click());
document.querySelector("#attachment-input").addEventListener("change", (event) => {
  const file = event.target.files?.[0];
  if (file) showToast(`파일 전송은 아직 지원하지 않습니다 · ${file.name}`);
  event.target.value = "";
});
document.querySelector("#emoji-button").addEventListener("click", () => {
  const start = messageInput.selectionStart;
  const end = messageInput.selectionEnd;
  messageInput.setRangeText("🙂", start, end, "end");
  messageInput.focus();
  messageInput.dispatchEvent(new Event("input", { bubbles: true }));
});
document.querySelector("#logout-button").addEventListener("click", async () => {
  hangUp();
  try { await api("/auth/logout", { method: "POST", body: { deviceId: deviceId() } }); } catch { /* Expired sessions are still cleared in this view. */ }
  realtime?.disconnect();
  realtime = null;
  currentUser = null;
  chats.splice(0, chats.length);
  activeChatId = null;
  renderChats();
  renderThread();
  messengerView.classList.add("hidden");
  messengerView.classList.remove("thread-open");
  closeDetailPanel();
  loginView.classList.remove("hidden");
  selectAuthMode("login");
});
document.querySelectorAll("[data-notice]").forEach((button) => button.addEventListener("click", (event) => {
  event.preventDefault();
  showToast(button.dataset.notice);
}));
document.querySelectorAll("#theme-button, #inbox-theme-button").forEach((button) => button.addEventListener("click", toggleTheme));
document.querySelector("#person-heading").addEventListener("click", renderDetailPanel);
document.querySelector("#call-button").addEventListener("click", startCall);
document.querySelector("#call-accept").addEventListener("click", acceptCall);
document.querySelector("#call-hangup").addEventListener("click", hangUp);
document.querySelector("#call-mute").addEventListener("click", toggleMute);
window.addEventListener("pagehide", hangUp);

const menuButton = document.querySelector("#main-menu-button");
const mainMenu = document.querySelector("#main-menu");
function setMenu(open) {
  mainMenu.classList.toggle("hidden", !open);
  menuButton.setAttribute("aria-expanded", String(open));
}
menuButton.addEventListener("click", (event) => {
  event.stopPropagation();
  setMenu(mainMenu.classList.contains("hidden"));
});
mainMenu.addEventListener("click", (event) => {
  if (event.target.closest(".menu-item")) setMenu(false);
});
document.addEventListener("click", (event) => {
  if (!mainMenu.classList.contains("hidden") && !event.target.closest(".menu-wrap")) setMenu(false);
});

const languageButton = document.querySelector("#language-button");
const languageMenu = document.querySelector("#language-menu");
languageButton.addEventListener("click", () => {
  const expanded = languageButton.getAttribute("aria-expanded") === "true";
  languageButton.setAttribute("aria-expanded", String(!expanded));
  languageMenu.classList.toggle("hidden", expanded);
});
languageMenu.addEventListener("click", (event) => {
  const choice = event.target.closest("[data-language]");
  if (!choice) return;
  languageMenu.classList.add("hidden");
  languageButton.setAttribute("aria-expanded", "false");
  if (choice.dataset.language === "ko") showToast("한국어 화면을 사용 중입니다.");
  else showToast("이 빌드는 한국어 화면만 제공합니다.");
});

document.addEventListener("keydown", (event) => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    if (!messengerView.classList.contains("hidden")) {
      messengerView.classList.remove("thread-open");
      chatSearch.focus();
    } else {
      languageMenu.classList.add("hidden");
    }
  }
  if (event.key === "Escape") {
    setMenu(false);
    languageMenu.classList.add("hidden");
    languageButton.setAttribute("aria-expanded", "false");
    if (detailPanel.classList.contains("is-open")) closeDetailPanel();
    else messengerView.classList.remove("thread-open");
  }
});

try {
  if (localStorage.getItem("gpass-theme") === "dark") {
    document.body.dataset.theme = "dark";
    document.querySelectorAll("#theme-button, #inbox-theme-button").forEach((button) => button.setAttribute("aria-label", "라이트 모드로 전환"));
  }
} catch { /* Browser storage may be disabled. */ }
restoreAccountSession();
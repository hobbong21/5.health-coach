// /login.html?code=...&state=kakao|google — 카카오·구글 인가 후 돌아오는 곳(운영본과 같은 주소).
// 로그인돼 있으면 현재 계정에 연결하고, 아니면 그 계정으로 로그인한 뒤 앱(/)으로 간다.
(async () => {
  const params = new URLSearchParams(location.search);
  const code = params.get("code");
  const provider = params.get("state") === "google" ? "google" : params.get("state") === "kakao" ? "kakao" : null;
  // 주소창에 인가 코드가 남지 않게 지운다(새로고침 재실행 방지).
  try { history.replaceState({}, document.title, location.pathname); } catch { /* 무시 */ }
  if (!code || !provider) {
    location.replace(params.get("error") ? `/?login_error=${encodeURIComponent(params.get("error"))}` : "/");
    return;
  }
  const label = provider === "kakao" ? "카카오" : "구글";
  const redirectUri = `${location.origin}${location.pathname}`;
  let deviceId;
  try { deviceId = localStorage.getItem("gpass-device-id") || localStorage.getItem("pass_device_id") || undefined; } catch { /* 무시 */ }
  const post = async (path, body) => {
    const response = await fetch(`/api${path}`, {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload?.error?.message ?? payload?.message ?? `${label} 처리에 실패했습니다.`);
    return payload;
  };
  try {
    const me = await fetch("/api/auth/me", { credentials: "same-origin" });
    if (me.ok) {
      document.querySelector("#callback-title").innerHTML = `${label} 계정을 연결하는 중이에요.`;
      await post(`/auth/${provider}/link`, { code, redirectUri });
    } else {
      await post(`/auth/${provider}`, { code, redirectUri, ...(deviceId ? { deviceId } : {}) });
    }
    location.replace("/");
  } catch (error) {
    document.querySelector("#callback-title").innerHTML = `${label} 로그인을 마치지 못했어요.`;
    document.querySelector("#callback-message").textContent = "다시 시도해 주세요.";
    document.querySelector("#callback-error").textContent = error.message;
    document.querySelector("#callback-home").classList.remove("hidden");
  }
})();

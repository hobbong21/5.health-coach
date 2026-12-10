// 약관·개인정보처리방침의 뒤로 가기(운영본의 인라인 onclick을 CSP에 맞게 옮김). 처음 들어왔으면 앱(/)으로 간다.
document.querySelectorAll("[data-doc-back]").forEach((button) => button.addEventListener("click", () => {
  if (history.length > 1) history.back();
  else location.href = "/";
}));

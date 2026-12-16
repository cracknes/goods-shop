// 브라우저 뒤로가기/앞으로가기로 페이지가 bfcache(뒤로가기 캐시)에서 복원되면,
// 스크립트를 다시 실행하지 않고 그 당시 화면(DOM)을 그대로 얼려서 보여줌 — 그 사이에
// 로그아웃하고 다른 계정으로 로그인했어도 뒤로가기 하면 예전 로그인 상태(예: 관리자)가
// 그대로 보이는 문제가 생김. pageshow 이벤트의 persisted 값으로 bfcache 복원을 감지해서
// 페이지를 새로고침하면, 실제 로그인 상태를 다시 정확히 불러오게 됨.
//
// (2026-10-31 수정) 안드로이드에서 <input type="file">로 사진 선택기를 열었다가 돌아올 때도
// 일부 브라우저/기기에서 이 pageshow(persisted:true)가 똑같이 발생해서, 관리자가 배너/상품
// 사진을 고르는 도중 작성 중이던 내용이 전부 날아가고 목록 화면으로 리셋되는 문제가 있었음
// (실제 사용자 리포트로 발견) — 사진 선택기를 연 직후 60초 동안은 이 새로고침을 건너뜀.
let recentFilePickerOpen = false;
document.addEventListener("click", (e) => {
  if (e.target.closest('input[type="file"]')) {
    recentFilePickerOpen = true;
    setTimeout(() => { recentFilePickerOpen = false; }, 60000);
  }
}, true);

window.addEventListener("pageshow", (event) => {
  if (event.persisted && !recentFilePickerOpen) location.reload();
});

// 로그인한 사용자가 5분 동안 아무 동작(마우스/키보드/터치/스크롤)도 안 하면 자동 로그아웃
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;
let idleTimer = null;

function setupIdleLogout() {
  // 로그인 시 "이 기기에서 로그인 상태 유지"를 체크했으면, 이 기기는 5분 무동작 자동로그아웃 예외로 처리함
  let autoLoginEnabled = false;
  try { autoLoginEnabled = localStorage.getItem("autoLoginEnabled") === "1"; } catch (_) {}
  if (autoLoginEnabled) return;

  const resetIdleTimer = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(async () => {
      await supabaseClient.auth.signOut();
      alert("5분 동안 활동이 없어 자동으로 로그아웃되었습니다.");
      location.href = "login.html";
    }, IDLE_TIMEOUT_MS);
  };
  // "scroll"은 버블링이 안 되는 이벤트라, document에 그냥 등록하면 페이지 전체 스크롤(window)만
  // 감지되고 .card/table처럼 내부에 자체 스크롤이 있는 영역(가로 스크롤 메뉴, 긴 목록 등)을
  // 스크롤하는 동작은 활동으로 안 잡혀서 자동로그아웃 타이머가 안 풀렸음 — capture 단계에서
  // 등록하면 어디서 스크롤이 나든 다 감지됨.
  ["mousemove", "keydown", "click", "touchstart"].forEach(evt => {
    document.addEventListener(evt, resetIdleTimer);
  });
  document.addEventListener("scroll", resetIdleTimer, true);
  resetIdleTimer();
}

// 모든 페이지 공통 상단 네비게이션. 로그인 상태에 따라 보여줄 링크가 다름.
async function renderNav() {
  const nav = document.getElementById("nav");
  let { data: { user } } = await supabaseClient.auth.getUser();

  // 관리자가 "접근 차단"으로 표시한 사용자는 세션이 남아있어도 즉시 로그아웃시키고 로그인 화면으로 보냄.
  // role도 같이 읽어서 "관리자로 지정"된 사용자의 관리자 메뉴 노출 여부까지 한 번의 조회로 처리함.
  let roleRow = null;
  if (user) {
    const { data } = await supabaseClient
      .from("user_roles")
      .select("role, blocked")
      .eq("user_id", user.id)
      .maybeSingle();
    roleRow = data;
    if (roleRow?.blocked) {
      await supabaseClient.auth.signOut();
      user = null;
      roleRow = null;
      if (!location.pathname.endsWith("login.html")) {
        alert("이 계정은 접근이 차단되었습니다.");
        location.href = "login.html";
        return;
      }
    }
  }

  if (user) setupIdleLogout();
  if (user && typeof touchPushLastLogin === "function") touchPushLastLogin(user);

  // 소셜 로그인(네이버/카카오)은 리다이렉트로 돌아온 이 시점에 처음 로그인이 확정되므로 여기서 기록
  if (user && sessionStorage.getItem("oauthLoginPending") === "1") {
    sessionStorage.removeItem("oauthLoginPending");
    await recordLogin(user);
  }

  // "이 기기에서 로그인 상태 유지"(자동로그인)를 켠 기기는 세션이 그대로 유지돼서 로그인 폼을
  // 다시 거치지 않는데, 그러면 recordLogin이 전혀 호출 안 돼서 이 기기로 다시 들어온 기록 자체가
  // 하나도 안 남는 문제가 있었음 — 브라우저를 새로 열어 세션스토리지가 비어있을 때(=새 방문)만
  // 한 번 기록해서, 같은 브라우저 세션 안에서 페이지를 이동/새로고침할 때마다 중복 기록되는 건 막음.
  let autoLoginEnabled = false;
  try { autoLoginEnabled = localStorage.getItem("autoLoginEnabled") === "1"; } catch (_) {}
  if (user && autoLoginEnabled && sessionStorage.getItem("loginRecordedThisSession") !== "1") {
    await recordLogin(user);
  }

  const isAdmin = user?.email === "admin@admin.com" || roleRow?.role === "admin";

  // 로그아웃 버튼 옆에 보여줄 사용자명 — 최고관리자 계정은 "Master", 그 외에는 내 정보에 저장한
  // 이름(소셜 로그인은 full_name), 이름이 없으면 이메일의 @ 앞부분만 보여줌(이메일 전체는 길어서 안 씀)
  const displayName = !user ? ""
    : user.email === "admin@admin.com" ? "Master"
    : user.user_metadata?.name || user.user_metadata?.full_name || (user.email ?? "").split("@")[0];

  // (2026-12-16 리디자인) 상단은 로고 + 알림 아이콘만 둠 — "관리자"·"로그아웃(이름)"은 마이 화면으로
  // 옮김(시안 기준). 마이 화면이 그려볼 수 있게 관리자 여부·표시 이름을 window.navUser로 넘겨줌.
  window.navUser = user ? { isAdmin, displayName } : null;
  document.dispatchEvent(new Event("nav-ready"));

  nav.innerHTML = `
    <a class="brand" href="index.html">JiHoo's House</a>
    <div class="nav-links">
      ${user
        ? `<a class="nav-bell" href="notifications.html" aria-label="알림(PUSH)내역">
             <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/></svg>
           </a>`
        : `<a href="login.html">로그인</a>`}
    </div>
  `;
}

// 로그아웃(마이 화면 버튼에서 호출)
async function logoutNow() {
  await supabaseClient.auth.signOut();
  location.href = "index.html";
}
renderNav();

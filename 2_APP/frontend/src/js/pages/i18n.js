/* ============================================================
   G-PASS — 공통 다국어(i18n) 엔진
   · 모든 페이지 <head> 에 한 줄 추가: <script src="<상대경로>/lib/i18n.js"></script>
   · pass_lang(localStorage) = ko | en | zh. ko 면 원문 그대로.
   · 사전(DICT) 기반으로 DOM 텍스트/속성을 자동 치환.
   · 원본 텍스트를 WeakMap 에 캐시 → 언어 실시간 전환/한국어 복원 가능.
   · MutationObserver 로 JS가 나중에 그린 콘텐츠도 자동 번역.
   · 창 전역: window.PassI18n = { get, set, t, apply }.
   ============================================================ */
(function (global) {
  'use strict';
  var LANG_KEY = 'pass_lang';
  var LANGS = { ko: '한국어', en: 'English', zh: '中文' };

  // ---- 번역 사전: 한국어 → { en, zh } (정확히 일치하는 텍스트만 치환) ----
  var DICT = {
    // 하단 네비 / 주요 화면
    '홈': { en: 'Home', zh: '首页' },
    '토크': { en: 'Talk', zh: '对话' },
    '전체': { en: 'All', zh: '全部' },
    '그룹증': { en: 'Group ID', zh: '群组证' },
    '관계 네트워크': { en: 'Network', zh: '关系网络' },
    '연락처': { en: 'Contacts', zh: '通讯录' },
    'PASS': { en: 'PASS', zh: 'PASS' },

    // 공통 액션
    '완료': { en: 'Done', zh: '完成' },
    '취소': { en: 'Cancel', zh: '取消' },
    '확인': { en: 'OK', zh: '确认' },
    '저장': { en: 'Save', zh: '保存' },
    '삭제': { en: 'Delete', zh: '删除' },
    '제거': { en: 'Remove', zh: '移除' },
    '다음': { en: 'Next', zh: '下一步' },
    '이전': { en: 'Back', zh: '上一步' },
    '뒤로': { en: 'Back', zh: '返回' },
    '건너뛰기': { en: 'Skip', zh: '跳过' },
    '만들기': { en: 'Create', zh: '创建' },
    '발급': { en: 'Issue', zh: '发放' },
    '수정': { en: 'Edit', zh: '编辑' },
    '편집': { en: 'Edit', zh: '编辑' },
    '추가': { en: 'Add', zh: '添加' },
    '초대': { en: 'Invite', zh: '邀请' },
    '초대 발송': { en: 'Send Invite', zh: '发送邀请' },
    '닫기': { en: 'Close', zh: '关闭' },
    '로그아웃': { en: 'Log out', zh: '退出登录' },
    '로그인': { en: 'Log in', zh: '登录' },
    '회원가입': { en: 'Sign up', zh: '注册' },
    '검색': { en: 'Search', zh: '搜索' },
    '불러오기': { en: 'Load', zh: '载入' },

    // 폼 라벨
    '이름': { en: 'Name', zh: '姓名' },
    '성별': { en: 'Gender', zh: '性别' },
    '남성': { en: 'Male', zh: '男' },
    '여성': { en: 'Female', zh: '女' },
    '이메일': { en: 'Email', zh: '邮箱' },
    '비밀번호': { en: 'Password', zh: '密码' },
    '휴대폰 번호': { en: 'Phone Number', zh: '手机号码' },
    '전화번호': { en: 'Phone', zh: '电话' },
    '관계': { en: 'Relation', zh: '关系' },
    '기타': { en: 'Other', zh: '其他' },
    '숫자 6자리': { en: '6 digits', zh: '6 位数字' },

    // 기능/증명서 이름
    '마이 트로피': { en: 'My Trophy', zh: '我的奖杯' },
    '가족증': { en: 'Family ID', zh: '家庭证' },
    '학급증': { en: 'Class ID', zh: '班级证' },
    '동호회증': { en: 'Club ID', zh: '社团证' },
    '신분증': { en: 'ID Card', zh: '身份证' },
    '신분증 추가하기': { en: 'Add ID Card', zh: '添加身份证' },
    '증명서': { en: 'Certificate', zh: '证明' },
    '증명서 이름': { en: 'Certificate Name', zh: '证明名称' },
    '증명서 포함': { en: 'Included', zh: '包含证明' },
    '대표 이미지': { en: 'Cover Image', zh: '封面图片' },
    '모임원': { en: 'Member', zh: '成员' },
    '상호 인증': { en: 'Mutual Auth', zh: '相互认证' },
    '상호 인증 기반 그룹 SNS': { en: 'Mutual-auth Group SNS', zh: '基于相互认证的群组社交' },
    '인증': { en: 'Verify', zh: '认证' },
    '인증 포인트': { en: 'Trust Points', zh: '认证积分' },
    '포인트 획득': { en: 'Earn Points', zh: '获取积分' },
    '내 누적 포인트': { en: 'My Points', zh: '我的累计积分' },
    '보이스피싱': { en: 'Voice Phishing', zh: '电话诈骗' },
    '보이스 피싱 방지': { en: 'Anti Voice-Phishing', zh: '防电话诈骗' },
    '가족끼리 안심콜': { en: 'Family Safe Call', zh: '家庭安心通话' },
    '프로필 편집': { en: 'Edit Profile', zh: '编辑资料' },
    '건강정보 관리': { en: 'Health Info', zh: '健康信息' },
    '기본 건강정보': { en: 'Basic Health Info', zh: '基本健康信息' },
    '내 건강정보': { en: 'My Health Info', zh: '我的健康信息' },
    '건강 뱃지': { en: 'Health Badge', zh: '健康徽章' },
    // 카드 부가 서비스
    '부가 서비스': { en: 'Add-on Service', zh: '附加服务' },
    '가족 건강': { en: 'Family Health', zh: '家庭健康' },
    '모임 서비스': { en: 'Club Service', zh: '社团服务' },
    '학급 서비스': { en: 'Class Service', zh: '班级服务' },
    '혈연 건강진단': { en: 'Family Health Check', zh: '亲属健康检查' },
    '혈연기반 유전병 진단': { en: 'Hereditary Disease Diagnosis', zh: '遗传病诊断' },
    '의료 정보': { en: 'Medical Info', zh: '医疗信息' },
    '응급 연락처': { en: 'Emergency Contact', zh: '紧急联系人' },
    '관계 네트워크 위': { en: 'Network', zh: '关系网络' },
    '관계 증명서 발급': { en: 'Issue Relation Certificate', zh: '发放关系证明' },
    '전체보기': { en: 'Full View', zh: '全部查看' },
    '공지': { en: 'Notice', zh: '公告' },
    '공지 추가': { en: 'Add Notice', zh: '添加公告' },
    '알림': { en: 'Notifications', zh: '通知' },

    // 상태
    '사용자': { en: 'User', zh: '用户' },
    '응답 대기': { en: 'Awaiting', zh: '等待响应' },
    '연락처 등록됨': { en: 'Registered', zh: '已登记' },
    '미시작': { en: 'Not started', zh: '未开始' },
    '연동중': { en: 'Connecting', zh: '连接中' },
    '준비 중': { en: 'Coming soon', zh: '即将推出' },
    '켜짐': { en: 'On', zh: '开' },
    '꺼짐': { en: 'Off', zh: '关' },

    // 환경설정(전체 페이지)
    '부가서비스': { en: 'Services', zh: '附加服务' },
    '환경설정': { en: 'Settings', zh: '设置' },
    '헬스케어': { en: 'Healthcare', zh: '健康管理' },
    '출입카드': { en: 'Access Cards', zh: '门禁卡' },
    '상점': { en: 'Store', zh: '商店' },
    '고객센터': { en: 'Support', zh: '客服中心' },
    '음성 안내': { en: 'Voice Guidance', zh: '语音提示' },
    '하드웨어 인증': { en: 'Hardware Auth', zh: '硬件认证' },
    '단말 관리': { en: 'Devices', zh: '设备管理' },
    '언어': { en: 'Language', zh: '语言' },

    // 약관/정책 화면 제목
    '이용약관': { en: 'Terms of Service', zh: '服务条款' },
    '개인정보 처리방침': { en: 'Privacy Policy', zh: '隐私政策' },
  };

  var curLang = 'ko';
  try { var l = global.localStorage.getItem(LANG_KEY); if (l && LANGS[l]) curLang = l; } catch (e) {}

  function t(ko) {
    if (curLang === 'ko' || !ko) return ko;
    var e = DICT[ko];
    return (e && e[curLang]) ? e[curLang] : ko;
  }

  // 원본(한국어) 텍스트 캐시 — 언어 전환/복원용
  var ORIG_TEXT = new WeakMap();   // textNode -> 원본 nodeValue
  var ORIG_ATTR = new WeakMap();   // element  -> { attr: 원본값 }
  var ATTRS = ['placeholder', 'aria-label', 'title', 'alt'];

  // 번역 제외 영역 — 스크립트/스타일/코드/사용자 입력값
  var SKIP_TAG = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, CODE: 1, PRE: 1, TEXTAREA: 1 };

  function translateTextNode(node) {
    var parent = node.parentNode;
    if (!parent || SKIP_TAG[parent.nodeName]) return;
    if (curLang === 'ko') {
      if (ORIG_TEXT.has(node)) { var o = ORIG_TEXT.get(node); if (node.nodeValue !== o) node.nodeValue = o; } // 복원
      return;
    }
    var cached = ORIG_TEXT.has(node);
    var orig = cached ? ORIG_TEXT.get(node) : node.nodeValue;
    var key = orig.trim();
    if (!key) return;
    var tr = t(key);
    if (tr === key) return; // 사전에 없으면 캐시·변경하지 않음(동적 텍스트 보호)
    if (!cached) ORIG_TEXT.set(node, orig); // 실제 번역할 때만 원본 캐시
    var next = orig.replace(key, tr);
    if (node.nodeValue !== next) node.nodeValue = next;
  }

  function translateAttrs(el) {
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i];
      if (!el.hasAttribute || !el.hasAttribute(a)) continue;
      var cache = ORIG_ATTR.get(el) || {};
      if (!(a in cache)) { cache[a] = el.getAttribute(a); ORIG_ATTR.set(el, cache); }
      var orig = cache[a];
      var key = (orig || '').trim();
      if (!key) continue;
      if (curLang === 'ko') { if (el.getAttribute(a) !== orig) el.setAttribute(a, orig); continue; }
      var tr = t(key);
      if (tr !== key) el.setAttribute(a, orig.replace(key, tr));
    }
  }

  function walk(root) {
    if (!root) return;
    // 요소 속성
    if (root.nodeType === 1) translateAttrs(root);
    // 텍스트 노드 순회
    var tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var n;
    while ((n = tw.nextNode())) translateTextNode(n);
    // 하위 요소 속성
    if (root.nodeType === 1 && root.querySelectorAll) {
      var els = root.querySelectorAll('*');
      for (var i = 0; i < els.length; i++) translateAttrs(els[i]);
    }
  }

  function apply() {
    if (!document.body) return;
    walk(document.body);
    document.documentElement.setAttribute('lang', curLang);
  }

  var observer = null;
  function startObserver() {
    if (observer || !global.MutationObserver || !document.body) return;
    observer = new MutationObserver(function (muts) {
      if (curLang === 'ko') return; // 복원 후에도 새 노드는 그대로 두면 됨
      for (var i = 0; i < muts.length; i++) {
        var m = muts[i];
        if (m.type === 'childList') {
          for (var j = 0; j < m.addedNodes.length; j++) {
            var nd = m.addedNodes[j];
            if (nd.nodeType === 3) translateTextNode(nd);
            else if (nd.nodeType === 1) walk(nd);
          }
        } else if (m.type === 'characterData') {
          translateTextNode(m.target);
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  function set(lang) {
    if (!LANGS[lang]) return;
    curLang = lang;
    try { global.localStorage.setItem(LANG_KEY, lang); } catch (e) {}
    apply();
  }

  function boot() {
    apply();
    startObserver();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();

  // 다른 탭에서 언어 변경 시 동기화
  global.addEventListener('storage', function (e) {
    if (e.key === LANG_KEY && e.newValue && LANGS[e.newValue]) { curLang = e.newValue; apply(); }
  });

  global.PassI18n = {
    LANGS: LANGS,
    get: function () { return curLang; },
    set: set,
    t: t,
    apply: apply,
    addDict: function (obj) { for (var k in obj) if (obj.hasOwnProperty(k)) DICT[k] = obj[k]; apply(); },
  };
})(window);

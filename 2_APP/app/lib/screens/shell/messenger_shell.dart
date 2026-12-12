import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../core/brand.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../main.dart' show showAppNotice, showAppToast, showCriticalAlert;
import '../../widgets/kit.dart';
import '../call/call_controller.dart';
import '../call/call_overlay.dart';
import '../views/consultant_view.dart';
import '../views/contacts_view.dart';
import '../views/feed_view.dart';
import '../views/alerts_view.dart';
import '../views/family_view.dart';
import '../views/guardian_view.dart';
import 'quick_record.dart';
import '../views/home_view.dart';
import '../views/myid_view.dart';
import '../views/points_view.dart';
import '../views/relations_view.dart';
import '../views/saved_view.dart';
import '../views/services_view.dart';
import '../views/settings_view.dart';
import '../views/support_view.dart';
import 'conversation_pane.dart';
import 'inbox.dart';
import 'messenger_controller.dart';

/// 웹 messenger-view와 같은 배치.
/// 넓은 화면(760px 초과): 왼쪽 대화 목록 + 오른쪽 대화(또는 메뉴에서 고른 화면) + 정보 패널.
/// 좁은 화면: 대화 목록 → 대화 / 메뉴 화면이 화면 전체를 차지한다.
class MessengerShell extends StatelessWidget {
  const MessengerShell({super.key});

  @override
  Widget build(BuildContext context) {
    final session = context.read<AppSession>();
    return MultiProvider(
      providers: [
        ChangeNotifierProvider(create: (_) {
          final chats = MessengerController(session);
          // 닥터 메시지가 오면 어느 화면에 있든 위에 알림을 띄운다(닥터 화면을 보고 있을 때는 목록만 새로 그림).
          chats.onDoctorMessage = (message) {
            if (chats.view == 'consultant') return;
            final title = '${message['title'] ?? ''}'.trim();
            showAppNotice('닥터 메시지: ${title.isEmpty ? message['body'] : title}', actionLabel: '보기', onAction: () => chats.setView('consultant'));
          };
          // 안심 케어 위험 알림: 어느 화면에 있든 알림을 띄운다. 긴급(SOS · 낙상 · 위험 수치)은 대화상자로.
          chats.onMonitorAlert = (alert) {
            if (alert['level'] == 'critical') {
              showCriticalAlert('${alert['title']}', '${alert['body']}', onOpen: () {
                GuardianView.tab = 'alerts';
                chats.setView('guardian');
              });
            } else {
              showAppNotice('안심 케어: ${alert['title']}', actionLabel: '보기', onAction: () {
                GuardianView.tab = 'alerts';
                chats.setView('guardian');
              });
            }
          };
          // 안부 체크(대상자): 어느 화면에 있든 바로 답할 수 있게 '나를 지켜보는 사람' 탭으로.
          chats.onMonitorCheckin = (checkin) => showAppNotice('안부 체크 ${checkin['slot']}: 괜찮으세요? 눌러서 답해 주세요', actionLabel: '답하기', onAction: () {
                GuardianView.tab = 'me';
                chats.setView('guardian');
              });
          chats.onMonitorDigest = (digest) => showAppNotice('${digest['title']} 요약이 도착했습니다', actionLabel: '보기', onAction: () {
                GuardianView.tab = 'watch';
                chats.setView('guardian');
              });
          chats.onMonitorFamily = (change) {
            if (change['status'] != 'pending') return;
            showAppNotice('${change['ownerName']}님이 안심 케어를 함께 지키자고 초대했습니다', actionLabel: '보기', onAction: () {
              GuardianView.tab = 'watch';
              chats.setView('guardian');
            });
          };
          chats.onMonitorInvite = (invite) => showAppNotice('${invite['watcherName']}님이 안심 케어 모니터링을 요청했습니다', actionLabel: '보기', onAction: () {
                GuardianView.tab = 'me';
                chats.setView('guardian');
              });
          return chats;
        }),
        ChangeNotifierProvider(
          create: (_) => CallController(session, showAppToast),
        ),
      ],
      child: const _Layout(),
    );
  }
}

/// 메뉴 화면의 머리글(웹 PassViews의 title·subtitle과 같은 글).
const _views = <String, (String?, String, String)>{
  'home': (null, kAppName, kAppSubtitle),
  'consultant': (null, 'AI 컨설턴트 닥터', '닥터가 보내는 추천과 상태 확인 메시지를 봅니다.'),
  'saved': ('SAVED', '저장 항목', '나에게 보내기 대화를 모았습니다.'),
  'contacts': ('DIRECT CONVERSATIONS', '연락처', '1:1 대화를 나눈 가입자만 표시합니다.'),
  'feed': (null, '소식', '인증된 관계의 소식을 모아 봅니다.'),
  'relations': (null, '관계 네트워크', '가족·친구·학급·직장·그룹을 그래프로 연결하고, 촌수와 연결 경로를 확인합니다.'),
  'myid': (null, '내 신분 카드 · 증명서', '본인 카드와 수락된 관계로 발급한 증명서를 관리합니다.'),
  'points': (null, '포인트 · 신뢰 정원', '실제 활동 기록으로 쌓이는 포인트입니다.'),
  'healthcare': (null, '헬스케어', '건강정보·바이탈·일지·복약·진료 기록과 가족력·권장 검진·유전 상담을 한곳에서 관리합니다.'),
  'notices': (null, '공지', '헬스케어커넥트 공지사항입니다.'),
  'payments': (null, '결제', '결제 시험과 결제 내역을 봅니다.'),
  'family': (null, '가족', '가족을 지키고(안심 케어), 혈연 · 지역 관계를 관리합니다.'),
  'alerts': (null, '알림', '닥터의 추천과 가족 위험 신호를 한곳에서 봅니다.'),
  'guardian': (null, '안심 케어', '부모님 · 자녀 · 위험 질환이 있는 가족의 위치와 건강 위험 신호를 실시간으로 받습니다.'),
  'support': (null, '고객센터', '문의를 남기고 접수 내역을 확인합니다.'),
  'settings': ('PREFERENCES / LOCAL', '설정', '앱 화면과 이 브라우저의 표시 옵션을 관리합니다.'),
};

/// 서브 메뉴(하단 메뉴): 건강 홈 · 대화 · 자주 쓰는 화면. 나머지는 ☰ 메뉴에 있다.
/// 가운데 'record'는 화면이 아니라 ＋ 기록 버튼(바로 기록 시트).
const _subMenu = <(String, String, IconData, IconData)>[
  ('home', '홈', Icons.home_outlined, Icons.home_rounded),
  ('healthcare', '헬스케어', Icons.favorite_border, Icons.favorite),
  ('record', '기록', Icons.add, Icons.add),
  ('family', '가족', Icons.family_restroom_outlined, Icons.family_restroom),
  ('chats', '대화', Icons.chat_bubble_outline, Icons.chat_bubble),
];

/// 하단 메뉴나 상단 메뉴바로 여는 화면(휴대폰에서 뒤로 화살표 대신 ☰ 메뉴를 둔다).
bool _inSubMenu(String view) => _subMenu.any((item) => item.$1 == view) || topMenuViews.any((item) => item.$1 == view);

/// 앱 하단 메뉴 모양: 고른 항목은 아이콘 뒤에 둥근 강조 배경, 안 읽은 대화 수 표시.
class _SubMenu extends StatelessWidget {
  const _SubMenu();

  @override
  Widget build(BuildContext context) {
    final chats = context.watch<MessengerController>();
    final primary = context.cs.primary;
    final unread = chats.unreadChats;
    return Material(
      color: context.cs.surface,
      child: Container(
        decoration: BoxDecoration(border: Border(top: BorderSide(color: context.gp.border))),
        child: SafeArea(
          top: false,
          child: SizedBox(
            height: 64,
            child: Row(children: [
              for (final (view, label, icon, activeIcon) in _subMenu)
                if (view == 'record')
                  Expanded(
                    child: Semantics(
                      button: true,
                      label: '기록하기',
                      excludeSemantics: true,
                      child: Center(
                        child: InkWell(
                          customBorder: const CircleBorder(),
                          onTap: () => showQuickRecord(context),
                          child: Container(
                            width: 50,
                            height: 50,
                            decoration: BoxDecoration(
                              shape: BoxShape.circle,
                              color: primary,
                              boxShadow: [BoxShadow(color: primary.withValues(alpha: .35), blurRadius: 10, offset: const Offset(0, 3))],
                            ),
                            child: const Icon(Icons.add, color: Colors.white, size: 30),
                          ),
                        ),
                      ),
                    ),
                  )
                else
                Expanded(
                  child: Semantics(
                    selected: chats.view == view,
                    button: true,
                    label: label,
                    excludeSemantics: true,
                    child: InkWell(
                      onTap: () => chats.setView(view),
                      // 고른 항목은 둥근 배경으로 보이므로 마우스를 올린 칸 전체 회색은 끈다.
                      hoverColor: Colors.transparent,
                      child: Column(mainAxisAlignment: MainAxisAlignment.center, children: [
                        AnimatedContainer(
                          duration: const Duration(milliseconds: 200),
                          width: 52,
                          height: 30,
                          decoration: BoxDecoration(
                            color: chats.view == view ? primary.withValues(alpha: .14) : Colors.transparent,
                            borderRadius: BorderRadius.circular(15),
                          ),
                          child: Badge(
                            isLabelVisible: (view == 'chats' && unread > 0) || (view == 'family' && chats.monitorUnread > 0),
                            backgroundColor: view == 'family' ? const Color(0xFFE5484D) : null,
                            label: Text('${view == 'family' ? chats.monitorUnread : unread}'),
                            child: Icon(chats.view == view ? activeIcon : icon, size: 22, color: chats.view == view ? primary : context.gp.secondaryText),
                          ),
                        ),
                        const SizedBox(height: 4),
                        // 좁은 칸(넓은 화면의 왼쪽 목록 아래)에서도 잘리지 않게 글자를 줄인다.
                        Padding(
                          padding: const EdgeInsets.symmetric(horizontal: 2),
                          child: FittedBox(
                            fit: BoxFit.scaleDown,
                            child: Text(
                              label,
                              maxLines: 1,
                              style: TextStyle(
                                fontSize: 11.5,
                                fontWeight: chats.view == view ? FontWeight.w700 : FontWeight.w500,
                                color: chats.view == view ? primary : context.gp.secondaryText,
                              ),
                            ),
                          ),
                        ),
                      ]),
                    ),
                  ),
                ),
            ]),
          ),
        ),
      ),
    );
  }
}

class _Layout extends StatelessWidget {
  const _Layout();

  @override
  Widget build(BuildContext context) {
    final chats = context.watch<MessengerController>();
    return LayoutBuilder(builder: (context, constraints) {
      final wide = constraints.maxWidth > 760;
      chats.wide = wide;
      final workspace = chats.view == 'chats' ? null : _Workspace(key: ValueKey(chats.view), view: chats.view, wide: wide);
      final Widget body;
      if (wide) {
        final inboxWidth = (constraints.maxWidth * .26).clamp(300.0, 420.0);
        body = Row(children: [
          SizedBox(width: inboxWidth, child: const Column(children: [Expanded(child: Inbox()), _SubMenu()])),
          VerticalDivider(width: 1, color: context.gp.border),
          Expanded(child: workspace ?? const ConversationPane()),
        ]);
      } else {
        // 대화방을 연 동안에는 입력창을 가리지 않게 하단 메뉴를 숨긴다.
        final page = workspace ?? (chats.threadOpen ? const ConversationPane() : const Inbox());
        body = workspace == null && chats.threadOpen ? page : Column(children: [Expanded(child: page), const _SubMenu()]);
      }
      return CallbackShortcuts(
        bindings: {
          const SingleActivator(LogicalKeyboardKey.keyK, control: true): () => _focusSearch(chats),
          const SingleActivator(LogicalKeyboardKey.keyK, meta: true): () => _focusSearch(chats),
          const SingleActivator(LogicalKeyboardKey.escape): () => _back(chats),
        },
        child: PopScope(
          canPop: false,
          onPopInvokedWithResult: (didPop, _) {
            if (!didPop) _back(chats);
          },
          child: Scaffold(
            // expand: 통화가 없을 때 오버레이가 크기 0이어도 화면 전체를 쓴다.
            body: Stack(fit: StackFit.expand, children: [
              Positioned.fill(child: body),
              if (chats.detailOpen && chats.view == 'chats' && chats.active != null)
                Positioned(
                  top: 0,
                  bottom: 0,
                  right: 0,
                  width: wide ? constraints.maxWidth.clamp(0, 420).toDouble() : constraints.maxWidth,
                  child: const DetailPanel(),
                ),
              const CallOverlay(),
            ]),
          ),
        ),
      );
    });
  }

  void _focusSearch(MessengerController chats) {
    if (chats.view != 'chats') chats.setView('chats');
    chats.closeThread();
    chats.searchFocus.requestFocus();
  }

  /// 뒤로(휴대폰 뒤로 단추 · Esc): 정보 패널 → 대화방 → 메뉴 화면 → 건강 홈 순으로 닫는다.
  void _back(MessengerController chats) {
    if (chats.detailOpen) {
      chats.toggleDetail(false);
    } else if (chats.view == 'chats' && chats.threadOpen && !chats.wide) {
      chats.closeThread();
    } else if (chats.view != 'home') {
      chats.setView('home');
    }
  }
}

class _Workspace extends StatelessWidget {
  const _Workspace({super.key, required this.view, required this.wide});
  final String view;
  final bool wide;

  @override
  Widget build(BuildContext context) {
    final chats = context.watch<MessengerController>();
    final (kicker, title, subtitle) = _views[view] ?? (null, view, '');
    final Widget? trailing = switch (view) {
      'saved' => CountChip('${chats.conversations.where((chat) => chat['kind'] == 'self').length}'),
      'contacts' => CountChip('${chats.conversations.where((chat) => chat['kind'] == 'direct').length}명'),
      'settings' when wide => const CountChip('● 저장됨'),
      _ => null,
    };
    final Widget content = switch (view) {
      'home' => const HomeView(),
      'consultant' => const ConsultantView(),
      'saved' => const SavedView(),
      'contacts' => const ContactsView(),
      'feed' => const FeedView(),
      'relations' => const RelationsView(),
      'myid' => const MyIdView(),
      'points' => const PointsView(),
      'healthcare' => HealthcareView(key: ValueKey('healthcare${chats.healthcareOpens}')),
      'notices' => const NoticesView(),
      'payments' => const PaymentsView(),
      'guardian' => const GuardianView(),
      'family' => FamilyView(key: ValueKey('family${chats.familyOpens}')),
      'alerts' => const AlertsView(),
      'support' => const SupportView(),
      _ => const SettingsView(),
    };
    // 휴대폰: 앱 상단바(제목만). 하단 메뉴로 연 화면은 뒤로 화살표 없이, ☰ 메뉴로 연 화면만 홈으로 돌아가는 화살표.
    // 하단 메뉴 화면의 상단바 왼쪽에는 ☰ 메뉴(나머지 화면·설정·로그아웃)를 둔다.
    final top = WorkspaceHeader(
            kicker: kicker,
            title: title,
            subtitle: subtitle,
            // 오른쪽: 화면별 표시 + 상단 메뉴바(공지 · 설정 · 결제). 넓은 화면은 대화 목록 머리글에 있다.
            trailing: wide ? trailing : Row(mainAxisSize: MainAxisSize.min, children: [?trailing, const TopMenuActions()]),
            compact: !wide,
            leading: !wide && _inSubMenu(view) ? const MainMenuButton() : null,
            // 고객센터는 설정 안의 하부 메뉴라 설정으로 돌아간다.
            onBack: view == 'home' || (!wide && _inSubMenu(view)) ? null : () => chats.setView(view == 'support' ? 'settings' : 'home'),
          );
    return Scaffold(
      backgroundColor: context.gp.secondaryBg,
      body: Column(children: [top, Expanded(child: content)]),
    );
  }
}

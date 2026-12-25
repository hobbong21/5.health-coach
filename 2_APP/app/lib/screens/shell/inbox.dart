import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../legal/legal_screens.dart';
import '../../widgets/kit.dart';
import 'messenger_controller.dart';

/// ☰ 메뉴의 항목. 공지·설정·결제는 상단 메뉴바([TopMenuActions])로,
/// 고객센터·야간 모드·로그아웃은 설정 안으로 옮겼다(2026-12-10 소유자 결정).
/// 2026-12-11 CTA 개선(소유자 결정): 하단 메뉴는 홈 · 헬스케어 · ＋ 기록 · 가족 · 대화, 상단은 🔔 알림 · 설정.
/// 자주 안 쓰는 화면(신분 · 증명서, 공지, 결제 등)은 ☰ 메뉴로.
/// 2026-12-12 범위 정리(경쟁력 향상 제안 07 · P10): 첫 검증(부모 지키기)과 관계가 적은 화면은 '더보기' 아래로 내렸다.
const menuViews = <(String, String, IconData)>[
  ('guardian', '안심 케어 (가족 지키기)', Icons.shield_outlined),
  ('relations', '관계 네트워크', Icons.hub_outlined),
  ('contacts', '연락처', Icons.person_outline),
  ('notices', '공지', Icons.campaign_outlined),
  ('payments', '결제 · 구독', Icons.credit_card_outlined),
];

/// ☰ 메뉴 '더보기'(자주 쓰지 않는 화면).
const moreMenuViews = <(String, String, IconData)>[
  ('saved', '저장 항목', Icons.bookmark_border),
  ('myid', '내 신분 카드 · 증명서', Icons.badge_outlined),
  ('feed', '소식', Icons.article_outlined),
  ('points', '포인트 · 신뢰 정원', Icons.spa_outlined),
];

/// 상단 메뉴바: 🔔 알림(닥터 메시지 + 안심 케어 위험 알림) · 설정.
const topMenuViews = <(String, String, IconData, IconData)>[
  ('alerts', '알림', Icons.notifications_none, Icons.notifications),
  ('settings', '설정', Icons.settings_outlined, Icons.settings),
];

class TopMenuActions extends StatelessWidget {
  const TopMenuActions({super.key});

  @override
  Widget build(BuildContext context) {
    final chats = context.watch<MessengerController>();
    return Row(mainAxisSize: MainAxisSize.min, children: [
      for (final (view, label, icon, activeIcon) in topMenuViews)
        IconButton(
          tooltip: label,
          visualDensity: VisualDensity.compact,
          isSelected: chats.view == view,
          style: IconButton.styleFrom(
            backgroundColor: chats.view == view ? context.cs.primary.withValues(alpha: .12) : null,
            foregroundColor: chats.view == view ? context.cs.primary : null,
          ),
          onPressed: () => chats.setView(view),
          icon: Badge(
            isLabelVisible: view == 'alerts' && chats.doctorUnread + chats.monitorUnread > 0,
            backgroundColor: chats.monitorUnread > 0 ? alertRed : null,
            label: Text('${chats.doctorUnread + chats.monitorUnread}'),
            child: Icon(icon),
          ),
          selectedIcon: Icon(activeIcon),
        ),
    ]);
  }
}

/// 왼쪽 대화 목록(웹 .inbox): ☰ 메뉴 + 검색 · 전체/읽지 않음/저장됨 · 연결 상태 · 목록 · 새 대화.
class Inbox extends StatelessWidget {
  const Inbox({super.key});

  @override
  Widget build(BuildContext context) {
    final chats = context.watch<MessengerController>();
    final session = context.read<AppSession>();
    final visible = chats.visibleChats;
    return Scaffold(
      backgroundColor: context.cs.surface,
      floatingActionButton: FloatingActionButton(
        tooltip: '새 대화',
        onPressed: () => showDialog(context: context, builder: (_) => ChangeNotifierProvider.value(value: chats, child: const NewConversationDialog())),
        child: const Icon(Icons.edit_outlined),
      ),
      body: SafeArea(
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(6, 8, 12, 4),
            child: Row(children: [
              const MainMenuButton(),
              const SizedBox(width: 4),
              Expanded(
                child: TextField(
                  focusNode: chats.searchFocus,
                  onChanged: chats.setQuery,
                  textInputAction: TextInputAction.search,
                  decoration: InputDecoration(
                    hintText: '검색',
                    prefixIcon: const Icon(Icons.search),
                    isDense: true,
                    filled: true,
                    fillColor: context.gp.secondaryBg,
                    border: OutlineInputBorder(borderRadius: BorderRadius.circular(999), borderSide: BorderSide.none),
                    enabledBorder: OutlineInputBorder(borderRadius: BorderRadius.circular(999), borderSide: BorderSide.none),
                  ),
                ),
              ),
              const TopMenuActions(),
            ]),
          ),
          PillTabs(
            padding: const EdgeInsets.fromLTRB(12, 4, 12, 4),
            items: const [('all', '전체'), ('unread', '읽지 않음'), ('saved', '저장됨')],
            selected: chats.filter,
            badges: {'unread': chats.unreadChats},
            onSelect: chats.setFilter,
          ),
          ValueListenableBuilder<String?>(
            valueListenable: session.realtime.status,
            builder: (context, status, _) => status == null
                ? const SizedBox.shrink()
                : Padding(
                    padding: const EdgeInsets.fromLTRB(16, 4, 16, 4),
                    child: Text(status, style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
                  ),
          ),
          Expanded(
            child: !chats.loaded
                ? const Center(child: CircularProgressIndicator())
                : RefreshIndicator(
                    onRefresh: chats.refresh,
                    child: visible.isEmpty
                        ? ListView(children: [
                            EmptyHint(chats.loadError ??
                                (chats.query.isNotEmpty || chats.filter != 'all' ? '일치하는 대화가 없어요' : '아직 대화가 없습니다. 새 대화를 시작해 보세요.')),
                          ])
                        : ListView.builder(
                            padding: const EdgeInsets.only(bottom: 88),
                            itemCount: visible.length,
                            itemBuilder: (context, index) => _ChatItem(chat: visible[index]),
                          ),
                  ),
          ),
        ]),
      ),
    );
  }
}

class MainMenuButton extends StatefulWidget {
  const MainMenuButton({super.key});

  @override
  State<MainMenuButton> createState() => _MainMenuButtonState();
}

class _MainMenuButtonState extends State<MainMenuButton> {
  /// 더보기를 펼쳤는지. 옆으로 뜨는 하위 메뉴는 휴대폰에서 열리지 않아 같은 목록 안에서 펼친다.
  bool more = false;

  @override
  Widget build(BuildContext context) {
    final chats = context.watch<MessengerController>();
    final session = context.watch<AppSession>();
    return MenuAnchor(
      alignmentOffset: const Offset(0, 4),
      style: MenuStyle(
        shape: WidgetStatePropertyAll(RoundedRectangleBorder(borderRadius: BorderRadius.circular(12))),
        padding: const WidgetStatePropertyAll(EdgeInsets.symmetric(vertical: 6)),
      ),
      builder: (context, controller, _) => IconButton(
        tooltip: '메뉴',
        icon: const Icon(Icons.menu),
        onPressed: () => controller.isOpen ? controller.close() : controller.open(),
      ),
      menuChildren: [
        SizedBox(
          width: 260,
          child: Padding(
            padding: const EdgeInsets.fromLTRB(14, 6, 14, 8),
            child: Row(children: [
              Avatar(name: session.displayName, url: session.user['avatar'] as String?, size: 34),
              const SizedBox(width: 10),
              Expanded(child: Text(session.displayName, style: const TextStyle(fontWeight: FontWeight.w600), overflow: TextOverflow.ellipsis)),
            ]),
          ),
        ),
        for (final (key, label, icon) in menuViews)
          MenuItemButton(
            leadingIcon: Icon(icon, size: 21, color: chats.view == key ? context.cs.primary : null),
            style: chats.view == key ? MenuItemButton.styleFrom(backgroundColor: context.cs.primary.withValues(alpha: .08)) : null,
            onPressed: () => chats.setView(key),
            child: Text(label),
          ),
        MenuItemButton(
          closeOnActivate: false,
          leadingIcon: const Icon(Icons.more_horiz, size: 21),
          trailingIcon: Icon(more ? Icons.expand_less : Icons.expand_more, size: 20),
          onPressed: () => setState(() => more = !more),
          child: Text(more ? '접기' : '더보기'),
        ),
        if (more)
          for (final (key, label, icon) in moreMenuViews)
            MenuItemButton(
              leadingIcon: Icon(icon, size: 21, color: chats.view == key ? context.cs.primary : null),
              onPressed: () => chats.setView(key),
              child: Text(label),
            ),
        const Divider(height: 12),
        const Padding(padding: EdgeInsets.fromLTRB(14, 2, 14, 6), child: HumanAidMark(size: 20)),
      ],
    );
  }
}

class _ChatItem extends StatelessWidget {
  const _ChatItem({required this.chat});
  final Map chat;

  @override
  Widget build(BuildContext context) {
    final chats = context.read<MessengerController>();
    final compact = context.select<AppSession, bool>((session) => session.flag('compactList'));
    final id = '${chat['id']}';
    final unread = (chat['unreadCount'] as num?)?.toInt() ?? 0;
    final isMuted = chats.muted.contains(id);
    final selected = chats.wide && chats.view == 'chats' && chats.activeId == id;
    final members = (chat['members'] as List?)?.cast<Map>() ?? const [];
    final name = chatName(chat);
    return Material(
      color: selected ? context.gp.fill : Colors.transparent,
      child: InkWell(
        onTap: () => chats.selectChat(id),
        child: Padding(
          padding: EdgeInsets.symmetric(horizontal: 10, vertical: compact ? 4 : 8),
          child: Row(children: [
            Avatar(
              name: name,
              url: chat['kind'] == 'direct' && members.isNotEmpty ? members.first['avatar'] as String? : null,
              size: compact ? 44 : 54,
              icon: chat['kind'] == 'self' ? Icons.bookmark_border : null,
            ),
            const SizedBox(width: 12),
            Expanded(
              child: DefaultTextStyle.merge(
                style: TextStyle(color: selected ? Colors.white : null),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Row(children: [
                    Expanded(
                      child: Text(name,
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(fontWeight: FontWeight.w600, color: isMuted && !selected ? context.gp.secondaryText : null)),
                    ),
                    Text(webListTime(chat['lastMessageAt']),
                        style: TextStyle(fontSize: 12, color: selected ? Colors.white70 : context.gp.secondaryText)),
                  ]),
                  const SizedBox(height: 2),
                  Row(children: [
                    Expanded(
                      child: Text('${chat['lastMessage'] ?? ''}',
                          maxLines: 1,
                          overflow: TextOverflow.ellipsis,
                          style: TextStyle(color: selected ? Colors.white70 : context.gp.secondaryText)),
                    ),
                    if (unread > 0)
                      Container(
                        margin: const EdgeInsets.only(left: 8),
                        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 1),
                        decoration: BoxDecoration(
                          color: selected ? Colors.white : isMuted ? context.gp.secondaryText : context.gp.badge,
                          borderRadius: BorderRadius.circular(12),
                        ),
                        child: Text('$unread',
                            style: TextStyle(color: selected ? context.gp.fill : Colors.white, fontSize: 12, fontWeight: FontWeight.w600)),
                      )
                    else if (chats.pinned.contains(id))
                      Padding(
                        padding: const EdgeInsets.only(left: 8),
                        child: Icon(Icons.push_pin_outlined, size: 16, color: selected ? Colors.white70 : context.gp.secondaryText),
                      ),
                  ]),
                ]),
              ),
            ),
          ]),
        ),
      ),
    );
  }
}

/// 웹 새 대화 창: 참여자 이메일(쉼표로 여러 명이면 그룹 이름 칸이 열림).
class NewConversationDialog extends StatefulWidget {
  const NewConversationDialog({super.key});

  @override
  State<NewConversationDialog> createState() => _NewConversationDialogState();
}

class _NewConversationDialogState extends State<NewConversationDialog> {
  final emails = TextEditingController();
  final title = TextEditingController();
  String error = '';
  bool busy = false;

  @override
  void dispose() {
    emails.dispose();
    title.dispose();
    super.dispose();
  }

  Future<void> submit() async {
    final chats = context.read<MessengerController>();
    final memberEmails = emails.text.split(',').map((email) => email.trim()).where((email) => email.isNotEmpty).toSet().toList();
    setState(() {
      busy = true;
      error = '';
    });
    try {
      final result = await chats.api.post('/conversations', {'memberEmails': memberEmails, 'title': title.text.trim()});
      if (!mounted) return;
      Navigator.pop(context);
      await chats.openConversation('${((result as Map)['conversation'] as Map)['id']}');
    } catch (cause) {
      if (mounted) setState(() => error = cause.toString());
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final group = emails.text.contains(',');
    return AlertDialog(
      title: Row(children: [
        const Expanded(child: Text('새 대화')),
        IconButton(onPressed: () => Navigator.pop(context), icon: const Icon(Icons.close), tooltip: '닫기'),
      ]),
      content: SizedBox(
        width: 380,
        child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          TextField(
            controller: emails,
            autofocus: true,
            onChanged: (_) => setState(() {}),
            onSubmitted: (_) => submit(),
            decoration: const InputDecoration(labelText: '참여자 이메일'),
          ),
          const SizedBox(height: 8),
          Text('그룹 대화는 이메일을 쉼표로 구분해 입력하세요. 참여자는 먼저 계정을 만들어야 합니다.',
              style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
          if (group) ...[
            const SizedBox(height: 12),
            TextField(controller: title, maxLength: 80, decoration: const InputDecoration(labelText: '그룹 이름', counterText: '')),
          ],
          if (error.isNotEmpty) ...[
            const SizedBox(height: 8),
            Text(error, style: TextStyle(color: context.gp.danger, fontSize: 13)),
          ],
        ]),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('취소')),
        TextButton(onPressed: busy ? null : submit, child: const Text('만들기')),
      ],
    );
  }
}

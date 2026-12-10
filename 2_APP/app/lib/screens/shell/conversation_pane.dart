import 'dart:async';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../call/call_controller.dart';
import 'messenger_controller.dart';

/// 고른 대화(웹 .conversation): 머리글(뒤로 · 상대 · 검색 · 통화 · 정보) · 메시지 · 입력창.
class ConversationPane extends StatelessWidget {
  const ConversationPane({super.key});

  @override
  Widget build(BuildContext context) {
    final chats = context.watch<MessengerController>();
    final chat = chats.active;
    final wallpaper = BoxDecoration(
      gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: context.gp.wallpaper),
    );
    if (chat == null) {
      return DecoratedBox(
        decoration: wallpaper,
        child: Center(
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 4),
            decoration: BoxDecoration(color: Colors.black.withValues(alpha: .22), borderRadius: BorderRadius.circular(14)),
            child: const Text('대화를 선택해 메시지를 시작하세요', style: TextStyle(color: Colors.white, fontSize: 15, fontWeight: FontWeight.w500)),
          ),
        ),
      );
    }
    return _Thread(key: ValueKey(chat['id']), chat: chat);
  }
}

class _Thread extends StatefulWidget {
  const _Thread({super.key, required this.chat});
  final Map chat;

  @override
  State<_Thread> createState() => _ThreadState();
}

class _ThreadState extends State<_Thread> {
  late final AppSession session = context.read<AppSession>();
  late final MessengerController chats = context.read<MessengerController>();
  late final String id = '${widget.chat['id']}';
  final input = TextEditingController();
  final inputFocus = FocusNode();
  final scroll = ScrollController();
  final subscriptions = <StreamSubscription>[];
  List<Map> messages = [];
  bool loading = true;
  Timer? typingStop;
  bool typingSent = false;

  Map get chat => widget.chat;

  @override
  void initState() {
    super.initState();
    session.realtime.emit('conversation:join', id);
    final realtime = session.realtime;
    subscriptions.addAll([
      realtime.on('message:new').listen((event) {
        final message = event.map;
        if ('${message['conversationId']}' != id || messages.any((item) => item['id'] == message['id'])) return;
        setState(() => messages.add(Map.of(message)));
        scrollToEnd();
        if ('${message['senderId']}' != session.userId) markRead();
      }),
      realtime.on('message:deleted').listen((event) {
        if ('${event.map['conversationId']}' != id) return;
        setState(() => messages.removeWhere((message) => message['id'] == event.map['messageId']));
      }),
    ]);
    inputFocus.onKeyEvent = (node, event) {
      // Enter = 보내기, Shift+Enter = 줄바꿈(웹과 같음).
      if (event is KeyDownEvent && event.logicalKey == LogicalKeyboardKey.enter && !HardwareKeyboard.instance.isShiftPressed) {
        send();
        return KeyEventResult.handled;
      }
      return KeyEventResult.ignored;
    };
    load();
  }

  @override
  void dispose() {
    for (final subscription in subscriptions) {
      subscription.cancel();
    }
    emitTyping(false);
    typingStop?.cancel();
    input.dispose();
    inputFocus.dispose();
    scroll.dispose();
    super.dispose();
  }

  Future<void> load() async {
    try {
      final data = await session.api.get('/conversations/$id/messages?limit=100');
      if (!mounted) return;
      setState(() {
        messages = ((data as Map)['messages'] as List).cast<Map>().map(Map.of).toList();
        loading = false;
      });
      scrollToEnd(jump: true);
      markRead();
    } catch (error) {
      if (!mounted) return;
      setState(() => loading = false);
      toast(context, '$error');
    }
  }

  void markRead() => session.api.post('/conversations/$id/read').catchError((_) => null);

  void scrollToEnd({bool jump = false}) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!scroll.hasClients) return;
      final end = scroll.position.maxScrollExtent;
      jump ? scroll.jumpTo(end) : scroll.animateTo(end, duration: const Duration(milliseconds: 200), curve: Curves.easeOut);
    });
  }

  void emitTyping(bool isTyping) {
    if (chat['kind'] == 'self' || typingSent == isTyping) return;
    typingSent = isTyping;
    session.realtime.emit('typing', {'conversationId': id, 'isTyping': isTyping});
  }

  void onChanged(String value) {
    emitTyping(value.trim().isNotEmpty);
    typingStop?.cancel();
    typingStop = Timer(const Duration(seconds: 3), () => emitTyping(false));
  }

  Future<void> send() async {
    final text = input.text.trim();
    if (text.isEmpty) return;
    final data = await guard(context, () => session.api.post('/conversations/$id/messages', {'body': text}));
    emitTyping(false);
    if (!mounted || data is! Map || data['message'] is! Map) return;
    input.clear();
    final message = Map.of(data['message'] as Map);
    if (!messages.any((item) => item['id'] == message['id'])) setState(() => messages.add(message));
    chats.refresh();
    scrollToEnd();
  }

  void insertEmoji() {
    final selection = input.selection;
    final text = input.text;
    final start = selection.start < 0 ? text.length : selection.start;
    final end = selection.end < 0 ? text.length : selection.end;
    input.value = TextEditingValue(
      text: text.replaceRange(start, end, '🙂'),
      selection: TextSelection.collapsed(offset: start + '🙂'.length),
    );
    inputFocus.requestFocus();
    onChanged(input.text);
  }

  Future<void> attach() async {
    final files = await FilePicker.pickFiles();
    final file = files.firstOrNull;
    if (file != null && mounted) toast(context, '파일 전송은 아직 지원하지 않습니다 · ${file.name}');
  }

  Future<void> deleteMessage(Map message) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('메시지 삭제'),
        content: const Text('이 메시지를 모든 참여자의 대화에서 지웁니다. 되돌릴 수 없습니다.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('취소')),
          TextButton(
            onPressed: () => Navigator.pop(context, true),
            child: Text('삭제', style: TextStyle(color: context.gp.danger)),
          ),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    if (await attempt(context, () => session.api.delete('/chat/messages/${message['id']}')) && mounted) {
      toast(context, '메시지를 삭제했습니다.');
    }
  }

  @override
  Widget build(BuildContext context) {
    final controller = context.watch<MessengerController>();
    final readReceipts = context.select<AppSession, bool>((session) => session.flag('readReceipts'));
    final name = chatName(chat);
    final kind = chat['kind'];
    final members = (chat['members'] as List?)?.cast<Map>() ?? const [];
    final typing = controller.typing.contains(id);
    final peerReadAt = chat['peerReadAt'] as String?;
    return Column(children: [
      Material(
        color: context.cs.surface,
        child: SafeArea(
          bottom: false,
          child: Container(
            height: 60,
            decoration: BoxDecoration(border: Border(bottom: BorderSide(color: context.gp.border))),
            padding: const EdgeInsets.symmetric(horizontal: 6),
            child: Row(children: [
              if (!controller.wide)
                IconButton(onPressed: controller.closeThread, tooltip: '대화 목록으로 돌아가기', icon: const Icon(Icons.arrow_back)),
              Expanded(
                child: InkWell(
                  borderRadius: BorderRadius.circular(10),
                  onTap: () => controller.toggleDetail(true),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 4),
                    child: Row(children: [
                      Avatar(
                        name: name,
                        url: kind == 'direct' && members.isNotEmpty ? members.first['avatar'] as String? : null,
                        size: 40,
                        icon: kind == 'self' ? Icons.bookmark_border : null,
                      ),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text(name, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
                          Text(typing ? '입력 중…' : chatStatus(chat),
                              maxLines: 1,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(fontSize: 13, color: typing ? context.cs.primary : context.gp.secondaryText)),
                        ]),
                      ),
                    ]),
                  ),
                ),
              ),
              IconButton(
                tooltip: '대화 검색',
                icon: const Icon(Icons.search),
                onPressed: () {
                  controller.closeThread();
                  controller.searchFocus.requestFocus();
                },
              ),
              if (kind == 'direct')
                IconButton(
                  tooltip: '음성 통화',
                  icon: const Icon(Icons.call_outlined),
                  onPressed: () => context.read<CallController>().start(chat),
                ),
              IconButton(tooltip: '대화 정보', icon: const Icon(Icons.more_vert), onPressed: () => controller.toggleDetail(true)),
            ]),
          ),
        ),
      ),
      Expanded(
        child: DecoratedBox(
          decoration: BoxDecoration(
            gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: context.gp.wallpaper),
          ),
          child: loading
              ? const Center(child: CircularProgressIndicator())
              : ContentWidth(
                  child: ListView.builder(
                    controller: scroll,
                    padding: const EdgeInsets.fromLTRB(10, 12, 10, 12),
                    itemCount: messages.length,
                    itemBuilder: (context, index) {
                      final message = messages[index];
                      final day = messageDay(message['createdAt']);
                      bool same(Map? other) =>
                          other != null && other['senderId'] == message['senderId'] && messageDay(other['createdAt']) == day;
                      final previous = index > 0 ? messages[index - 1] : null;
                      final next = index + 1 < messages.length ? messages[index + 1] : null;
                      final mine = '${message['senderId']}' == session.userId;
                      final created = message['createdAt'] as String?;
                      return Column(children: [
                        if (previous == null || messageDay(previous['createdAt']) != day) _DayChip(day),
                        _Bubble(
                          message: message,
                          mine: mine,
                          group: kind == 'group',
                          first: !same(previous),
                          last: !same(next),
                          receipt: mine && readReceipts && kind != 'self'
                              ? (peerReadAt != null && created != null && created.compareTo(peerReadAt) <= 0)
                              : null,
                          onDelete: mine ? () => deleteMessage(message) : null,
                        ),
                      ]);
                    },
                  ),
                ),
        ),
      ),
      Material(
        color: context.cs.surface,
        child: SafeArea(
          top: false,
          child: ContentWidth(
            child: Padding(
              padding: const EdgeInsets.fromLTRB(8, 6, 8, 8),
              child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
                Expanded(
                  child: Container(
                    decoration: BoxDecoration(color: context.gp.secondaryBg, borderRadius: BorderRadius.circular(22)),
                    child: Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
                      IconButton(tooltip: '이모지 추가', onPressed: insertEmoji, icon: Icon(Icons.sentiment_satisfied_alt_outlined, color: context.gp.secondaryText)),
                      Expanded(
                        child: TextField(
                          controller: input,
                          focusNode: inputFocus,
                          minLines: 1,
                          maxLines: 5,
                          onChanged: onChanged,
                          decoration: const InputDecoration(
                            hintText: '메시지',
                            border: InputBorder.none,
                            enabledBorder: InputBorder.none,
                            focusedBorder: InputBorder.none,
                            contentPadding: EdgeInsets.symmetric(vertical: 12),
                          ),
                        ),
                      ),
                      IconButton(tooltip: '파일 첨부', onPressed: attach, icon: Icon(Icons.attach_file, color: context.gp.secondaryText)),
                    ]),
                  ),
                ),
                const SizedBox(width: 6),
                IconButton.filled(onPressed: send, tooltip: '보내기', icon: const Icon(Icons.send_rounded)),
              ]),
            ),
          ),
        ),
      ),
    ]);
  }
}

class _DayChip extends StatelessWidget {
  const _DayChip(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Container(
        margin: const EdgeInsets.symmetric(vertical: 8),
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
        decoration: BoxDecoration(color: Colors.black.withValues(alpha: .22), borderRadius: BorderRadius.circular(12)),
        child: Text(text, style: const TextStyle(color: Colors.white, fontSize: 12.5, fontWeight: FontWeight.w500)),
      );
}

/// 웹 메시지 묶음: 같은 사람·같은 날 연속 메시지는 첫 줄에 이름, 마지막 줄에 꼬리와 (그룹이면) 아바타.
class _Bubble extends StatelessWidget {
  const _Bubble({
    required this.message,
    required this.mine,
    required this.group,
    required this.first,
    required this.last,
    required this.receipt,
    this.onDelete,
  });
  final Map message;
  final bool mine;
  final bool group;
  final bool first;
  final bool last;
  final bool? receipt;
  final VoidCallback? onDelete;

  @override
  Widget build(BuildContext context) {
    final gp = context.gp;
    final metaColor = mine ? gp.metaOut : gp.metaIn;
    final author = '${message['senderName'] ?? ''}';
    final bubble = GestureDetector(
      onLongPress: onDelete,
      onSecondaryTap: onDelete,
      child: Container(
        constraints: BoxConstraints(maxWidth: MediaQuery.sizeOf(context).width.clamp(0, 760) * .72),
        margin: EdgeInsets.only(top: first ? 4 : 1, bottom: last ? 4 : 1),
        padding: const EdgeInsets.fromLTRB(10, 6, 10, 5),
        decoration: BoxDecoration(
          color: mine ? gp.bubbleOut : gp.bubbleIn,
          borderRadius: BorderRadius.only(
            topLeft: const Radius.circular(14),
            topRight: const Radius.circular(14),
            bottomLeft: Radius.circular(!mine && last ? 4 : 14),
            bottomRight: Radius.circular(mine && last ? 4 : 14),
          ),
          boxShadow: [BoxShadow(color: Colors.black.withValues(alpha: .12), blurRadius: 2, offset: const Offset(0, 1))],
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
          if (group && !mine && first)
            Text(author, style: TextStyle(fontSize: 13, fontWeight: FontWeight.w600, color: context.cs.primary)),
          Wrap(alignment: WrapAlignment.end, crossAxisAlignment: WrapCrossAlignment.end, spacing: 8, children: [
            Text('${message['body'] ?? ''}', style: TextStyle(fontSize: 15.5, height: 1.35, color: mine ? gp.bubbleOutText : context.cs.onSurface)),
            Row(mainAxisSize: MainAxisSize.min, children: [
              Text(koTime(message['createdAt']), style: TextStyle(fontSize: 11.5, color: metaColor)),
              if (receipt != null) ...[
                const SizedBox(width: 3),
                Tooltip(
                  message: receipt! ? '상대가 읽음' : '전송됨',
                  child: Icon(receipt! ? Icons.done_all : Icons.done, size: 15, color: metaColor),
                ),
              ],
            ]),
          ]),
        ]),
      ),
    );
    if (!group || mine) return Align(alignment: mine ? Alignment.centerRight : Alignment.centerLeft, child: bubble);
    return Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
      SizedBox(width: 38, child: last ? Avatar(name: author, size: 32) : null),
      const SizedBox(width: 4),
      Flexible(child: Align(alignment: Alignment.centerLeft, child: bubble)),
    ]);
  }
}

/// 웹 detail-panel: 사용자/그룹 정보 · 고정 · 알림 · 멤버 · 공유 항목 · 저장 안내.
class DetailPanel extends StatelessWidget {
  const DetailPanel({super.key});

  @override
  Widget build(BuildContext context) {
    final chats = context.watch<MessengerController>();
    final session = context.read<AppSession>();
    final chat = chats.active;
    if (chat == null) return const SizedBox.shrink();
    final id = '${chat['id']}';
    final kind = chat['kind'];
    final name = chatName(chat);
    final isPinned = chats.pinned.contains(id);
    final isMuted = chats.muted.contains(id);
    final me = (name: session.displayName.isEmpty ? '나' : session.displayName, note: '내 계정');
    final others = ((chat['members'] as List?)?.cast<Map>() ?? const []).map((member) => (name: '${member['displayName'] ?? ''}', note: '${member['email'] ?? ''}'));
    final memberList = kind == 'self' ? [me] : kind == 'group' ? [me, ...others] : others.toList();
    Widget action(IconData icon, String label, bool active, VoidCallback onTap) => Expanded(
          child: OutlinedButton.icon(
            style: OutlinedButton.styleFrom(
              foregroundColor: active ? context.cs.primary : null,
              minimumSize: const Size.fromHeight(44),
            ),
            onPressed: onTap,
            icon: Icon(icon, size: 18),
            label: Text(label),
          ),
        );
    return Material(
      color: context.cs.surface,
      elevation: 8,
      child: SafeArea(
        child: ListView(padding: const EdgeInsets.only(bottom: 24), children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(4, 4, 16, 4),
            child: Row(children: [
              IconButton(onPressed: () => chats.toggleDetail(false), tooltip: '정보 닫기', icon: const Icon(Icons.close)),
              Text(kind == 'group' ? '그룹 정보' : '사용자 정보', style: const TextStyle(fontSize: 18, fontWeight: FontWeight.w600)),
            ]),
          ),
          const SizedBox(height: 8),
          Center(child: Avatar(name: name, size: 96, icon: kind == 'self' ? Icons.bookmark_border : null)),
          const SizedBox(height: 10),
          Center(child: Text(name, style: const TextStyle(fontSize: 19, fontWeight: FontWeight.w600))),
          Center(child: Text(chatStatus(chat), style: TextStyle(color: context.gp.secondaryText))),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
            child: Row(children: [
              action(Icons.push_pin_outlined, isPinned ? '상단 고정됨' : '대화 고정', isPinned, () => chats.togglePin(id)),
              const SizedBox(width: 8),
              action(isMuted ? Icons.notifications_off_outlined : Icons.notifications_none, isMuted ? '알림 끔' : '알림 켬', isMuted,
                  () => chats.toggleMute(id)),
            ]),
          ),
          Section(
            title: kind == 'group' ? '멤버' : '연락처',
            trailing: Text('${memberList.length}', style: TextStyle(color: context.gp.secondaryText)),
            padding: false,
            children: [
              for (final member in memberList)
                ListTile(
                  dense: true,
                  leading: Avatar(name: member.name, size: 34),
                  title: Text(member.name, style: const TextStyle(fontWeight: FontWeight.w500)),
                  subtitle: Text(member.note),
                ),
            ],
          ),
          Section(title: '공유 항목', children: [
            Text('파일·미디어 전송은 아직 지원하지 않습니다. 메시지는 텍스트만 저장됩니다.', style: TextStyle(color: context.gp.secondaryText)),
          ]),
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Icon(Icons.info_outline, size: 20, color: context.gp.secondaryText),
              const SizedBox(width: 10),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  const Text('대화 저장 정보', style: TextStyle(fontWeight: FontWeight.w600)),
                  Text('이 대화와 메시지는 서버 데이터베이스에 저장됩니다.', style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
                ]),
              ),
            ]),
          ),
        ]),
      ),
    );
  }
}

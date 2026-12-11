import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/device_contacts.dart';
import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';
import '../shell/messenger_controller.dart';

/// 연락처(웹 contacts 화면): 1:1 대화 상대 카드 · 안내 · 전화번호로 친구 찾기 · 카카오 친구.
class ContactsView extends StatelessWidget {
  const ContactsView({super.key});

  @override
  Widget build(BuildContext context) {
    final chats = context.watch<MessengerController>();
    final direct = chats.conversations.where((chat) => chat['kind'] == 'direct').toList();
    return WorkspaceList(children: [
      Padding(
        padding: const EdgeInsets.fromLTRB(16, 16, 16, 0),
        child: LayoutBuilder(builder: (context, constraints) {
          final columns = constraints.maxWidth > 640 ? 2 : 1;
          final width = (constraints.maxWidth - (columns - 1) * 10) / columns;
          return Wrap(spacing: 10, runSpacing: 10, children: [
            for (final chat in direct)
              SizedBox(
                width: width,
                child: Card(
                  clipBehavior: Clip.antiAlias,
                  child: ContactRow(
                    name: chatName(chat),
                    subtitle: chatStatus(chat),
                    avatar: ((chat['members'] as List?)?.cast<Map>().firstOrNull)?['avatar'] as String?,
                    actions: [Text('열기 →', style: TextStyle(color: context.cs.primary, fontWeight: FontWeight.w600))],
                    onTap: () => chats.selectChat('${chat['id']}'),
                  ),
                ),
              ),
          ]);
        }),
      ),
      const Footnote('휴대폰 연락처는 아래에서 직접 허용했을 때만 읽고, 번호는 해시로만 저장합니다.'),
      const _ContactSync(),
      const _KakaoFriends(),
    ]);
  }
}

/// 전화번호로 친구 찾기(웹 mountContactSync).
class _ContactSync extends StatefulWidget {
  const _ContactSync();

  @override
  State<_ContactSync> createState() => _ContactSyncState();
}

class _ContactSyncState extends State<_ContactSync> {
  static const _autoSyncKey = 'contactsAutosync';
  static const _autoSyncInterval = Duration(hours: 6);
  final lines = TextEditingController();
  List<Map>? contacts;
  String? error;
  DateTime? autoSyncAt;
  bool syncing = false;

  AppSession get session => context.read<AppSession>();

  @override
  void initState() {
    super.initState();
    start();
  }

  @override
  void dispose() {
    lines.dispose();
    super.dispose();
  }

  Future<void> start() async {
    try {
      final saved = jsonDecode(await session.store.read(_autoSyncKey) ?? 'null');
      if (saved is Map) autoSyncAt = DateTime.tryParse('${saved['at']}');
    } catch (_) {}
    await refresh();
    // 앱에서 자동 동기화를 켰다면 화면을 열 때 조용히 다시 맞춘다(권한이 사라졌으면 끈다).
    if (DeviceContacts.canAutoSync && autoSyncAt != null && DateTime.now().difference(autoSyncAt!) > _autoSyncInterval) {
      try {
        await syncDevice(quiet: true);
        await refresh();
      } catch (_) {
        await setAutoSync(null);
      }
    }
  }

  Future<void> refresh() async {
    try {
      final data = await session.api.get('/contacts');
      if (mounted) setState(() => contacts = (data as List).cast<Map>());
    } catch (cause) {
      if (mounted) setState(() => error = '$cause');
    }
  }

  Future<void> setAutoSync(DateTime? at) async {
    await session.store.write(_autoSyncKey, at == null ? null : jsonEncode({'at': at.toIso8601String()}));
    if (mounted) setState(() => autoSyncAt = at);
  }

  /// 서버 한도(한 번에 1000명)에 맞춰 나눠 보낸다.
  Future<(int, int)> syncEntries(List<Map<String, String>> entries) async {
    var total = 0;
    var matched = 0;
    for (var start = 0; start < entries.length; start += 1000) {
      final result = await session.api.post('/contacts/sync', {'contacts': entries.sublist(start, (start + 1000).clamp(0, entries.length))}) as Map;
      total += (result['total'] as num).toInt();
      matched += (result['matched'] as num).toInt();
    }
    return (total, matched);
  }

  Future<void> syncDevice({bool quiet = false}) async {
    final entries = await DeviceContacts.read();
    if (entries.isEmpty) {
      if (!quiet && mounted) toast(context, '불러올 전화번호가 없습니다.');
      return;
    }
    final (total, matched) = await syncEntries(entries);
    if (DeviceContacts.canAutoSync) await setAutoSync(DateTime.now());
    if ((!quiet || matched > 0) && mounted) toast(context, '휴대폰 연락처 $total명 중 $matched명이 가입자입니다.');
  }

  Future<void> submit() async {
    final entries = lines.text.split(RegExp(r'\r?\n')).map((line) => line.trim()).where((line) => line.isNotEmpty).map((line) {
      final parts = line.split(',').map((part) => part.trim()).toList();
      return parts.length > 1 ? {'displayName': parts[0], 'phone': parts[1]} : {'phone': parts[0]};
    }).toList();
    final result = await guard(context, () => session.api.post('/contacts/sync', {'contacts': entries}));
    if (result is Map && mounted) {
      toast(context, '${result['total']}명 중 ${result['matched']}명이 가입자입니다.');
      await refresh();
    }
  }

  Future<void> run(Future<void> Function() action) async {
    if (await attempt(context, action)) await refresh();
  }

  @override
  Widget build(BuildContext context) {
    final list = contacts ?? const [];
    final provider = DeviceContacts.provider;
    final chats = context.read<MessengerController>();
    return Section(
      title: '전화번호로 친구 찾기',
      trailing: CountChip('${list.where((entry) => entry['registered'] == true).length} / ${list.length}'),
      children: [
        if (provider == null)
          Text('이 기기에서는 휴대폰 연락처를 읽을 수 없어 아래에 직접 입력합니다. 헬스케어커넥트 앱(Android·iOS)에서는 휴대폰 연락처를 불러올 수 있습니다.',
              style: TextStyle(fontSize: 13, color: context.gp.secondaryText))
        else
          FormFooter(
            note: autoSyncAt != null ? '자동 동기화 켜짐 · 마지막 ${dateTimeShort(autoSyncAt!.toIso8601String())}' : '허용하면 휴대폰 연락처를 읽고, 이후 이 화면을 열 때 자동으로 맞춥니다.',
            actions: [
              if (autoSyncAt != null) QuietButton('자동 동기화 끄기', onPressed: () => setAutoSync(null)),
              SaveButton('휴대폰 연락처 불러오기', onPressed: syncing
                  ? null
                  : () async {
                      setState(() => syncing = true);
                      await run(syncDevice);
                      if (mounted) setState(() => syncing = false);
                    }),
            ],
          ),
        const SizedBox(height: 12),
        LabeledField(label: '한 줄에 한 명씩 "이름, 전화번호"', controller: lines, hint: '홍길동, 010-1234-5678', maxLines: 4),
        FormFooter(
          note: '번호는 가입자 확인에만 쓰고 해시로만 저장합니다. 휴대폰 연락처는 위 버튼을 눌러 허용했을 때만 읽습니다.',
          actions: [SaveButton('찾기', onPressed: submit)],
        ),
        const SizedBox(height: 8),
        if (contacts == null && error == null) const Center(child: Padding(padding: EdgeInsets.all(12), child: CircularProgressIndicator())),
        if (error != null) EmptyHint(error!),
        for (final entry in list)
          ContactRow(
            name: '${entry['displayName'] ?? (entry['target'] as Map?)?['name'] ?? '이름 없음'}',
            subtitle: entry['registered'] == true
                ? '헬스케어커넥트 가입자 · ${(entry['target'] as Map?)?['name'] ?? ''}'
                : entry['invitedAt'] != null
                    ? '미가입 · ${longDate(entry['invitedAt'])} 초대 기록'
                    : '미가입',
            actions: [
              if (entry['registered'] == true)
                QuietButton('대화', onPressed: () => guard(context, () => chats.openChatWith('${(entry['target'] as Map)['id']}')))
              else
                QuietButton('초대 기록', onPressed: () => run(() => session.api.post('/contacts/${entry['hashedPhone']}/invite'))),
              QuietButton('삭제', danger: true, onPressed: () => run(() => session.api.delete('/contacts/${entry['id']}'))),
            ],
          ),
        const SizedBox(height: 8),
        Text("'초대 기록'은 초대한 시각만 남깁니다. 실제 문자나 카카오톡은 보내지 않습니다.", style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
      ],
    );
  }
}

/// 카카오 친구 불러오기(웹 mountKakaoFriends).
class _KakaoFriends extends StatefulWidget {
  const _KakaoFriends();

  @override
  State<_KakaoFriends> createState() => _KakaoFriendsState();
}

class _KakaoFriendsState extends State<_KakaoFriends> {
  Map? result;
  String? error;
  bool loading = false;

  Future<void> load() async {
    setState(() {
      loading = true;
      error = null;
    });
    try {
      final data = await context.read<AppSession>().api.get('/contacts/kakao-friends');
      if (mounted) setState(() => result = data as Map);
    } catch (cause) {
      if (mounted) setState(() => error = '$cause');
    } finally {
      if (mounted) setState(() => loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final friends = ((result?['friends'] as List?) ?? const []).cast<Map>();
    final diagnostic = result?['diagnostic'] as Map?;
    final chats = context.read<MessengerController>();
    final api = context.read<AppSession>().api;
    return Section(title: '카카오 친구', children: [
      FormFooter(
        note: '카카오로 로그인(연결)한 계정은 카카오톡 친구 중 헬스케어커넥트 가입자를 찾을 수 있습니다.',
        actions: [SaveButton('카카오 친구 불러오기', onPressed: loading ? null : load)],
      ),
      if (loading) const Padding(padding: EdgeInsets.all(12), child: Center(child: CircularProgressIndicator())),
      if (error != null) EmptyHint(error!),
      if (diagnostic != null) Footnote('${diagnostic['hint']}'),
      if (result?['source'] == 'kakao-demo') const Footnote('개발 서버 예시 친구 목록입니다.'),
      if (result != null && friends.isEmpty) const EmptyHint('불러온 친구가 없습니다.'),
      for (final friend in friends)
        ContactRow(
          name: '${friend['name']}',
          subtitle: friend['registered'] == true ? (friend['relationConfirmed'] == true ? '헬스케어커넥트 가입자 · 관계 인증됨' : '헬스케어커넥트 가입자') : '미가입',
          actions: [
            if (friend['registered'] == true)
              QuietButton('대화', onPressed: () => guard(context, () => chats.openChatWith('${friend['userId']}')))
            else
              QuietButton('초대 기록', onPressed: () async {
                if (await attempt(context, () => api.post('/contacts/${friend['hashedPhone']}/invite', {'channel': 'kakao'})) && context.mounted) {
                  toast(context, '초대 시각을 기록했습니다.');
                }
              }),
          ],
        ),
    ]);
  }
}

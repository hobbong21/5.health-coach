import 'dart:async';

import 'package:flutter/material.dart';

import '../../core/api.dart';
import '../../core/location_report.dart';
import '../views/family_view.dart';
import '../../core/session.dart';

/// 웹 app.js의 화면 상태: 대화 목록 · 고른 대화 · 목록 분류 · 지금 화면(view) · 정보 패널.
/// view: chats | saved | contacts | feed | relations | myid | points | healthcare | notices | payments | support | settings
class MessengerController extends ChangeNotifier {
  MessengerController(this.session) {
    final realtime = session.realtime;
    _subscriptions.addAll([
      realtime.on('conversation:new').listen((_) => refresh()),
      realtime.on('message:new').listen((event) => _onMessage(event.map)),
      realtime.on('message:deleted').listen((_) => refresh()),
      realtime.on('conversation:read').listen((event) => _onRead(event.map)),
      realtime.on('typing').listen((event) => _onTyping(event.map)),
      realtime.on('consultant:message').listen((event) => _onDoctorMessage(event.map)),
      realtime.on('consultant:read').listen((_) => refreshDoctor()),
      // 안심 케어: 보호자는 위험 알림 · 위치를, 대상자는 요청 · 연결 변경을 받는다.
      realtime.on('monitor:alert').listen((event) => _onMonitorAlert(event.map)),
      realtime.on('monitor:location').listen((_) => _bumpMonitor()),
      realtime.on('monitor:link').listen((_) => _bumpMonitor()),
      realtime.on('monitor:invite').listen((event) => _onMonitorInvite(event.map)),
      // 2026-12-12: 알림 확인 표시 · 안부 체크(대상자) · 오늘의 가족 요약 · 함께 지키기 초대
      realtime.on('monitor:ack').listen((_) => _bumpMonitor()),
      realtime.on('monitor:checkin-answer').listen((_) => _bumpMonitor()),
      realtime.on('monitor:checkin').listen((event) {
        _bumpMonitor();
        onMonitorCheckin?.call(event.map);
      }),
      realtime.on('monitor:digest').listen((event) {
        _bumpMonitor();
        onMonitorDigest?.call(event.map);
      }),
      realtime.on('monitor:family').listen((event) {
        _bumpMonitor();
        onMonitorFamily?.call(event.map);
      }),
    ]);
    refresh();
    refreshDoctor();
    refreshMonitor();
    LocationReporter.instance.refresh(api);
  }

  /// 안 읽은 안심 케어 위험 알림 수.
  int monitorUnread = 0;

  /// 위험 알림 · 위치 · 연결이 바뀌면 늘어난다(안심 케어 화면이 다시 불러옴).
  int monitorVersion = 0;

  /// 위험 알림 · 모니터링 요청이 실시간으로 왔을 때(셸이 화면 위 알림을 띄운다).
  void Function(Map alert)? onMonitorAlert;
  void Function(Map invite)? onMonitorInvite;
  void Function(Map checkin)? onMonitorCheckin;
  void Function(Map digest)? onMonitorDigest;
  void Function(Map change)? onMonitorFamily;

  Future<void> refreshMonitor() async {
    try {
      monitorUnread = ((await api.get('/monitor/alerts') as Map)['unread'] as num?)?.toInt() ?? 0;
      monitorVersion += 1;
      notifyListeners();
    } catch (_) {
      // 표시용 숫자라 실패해도 다음 이벤트에서 다시 맞춘다.
    }
  }

  void _bumpMonitor() {
    monitorVersion += 1;
    notifyListeners();
  }

  void _onMonitorAlert(Map alert) {
    monitorUnread += 1;
    _bumpMonitor();
    onMonitorAlert?.call(alert);
  }

  void _onMonitorInvite(Map invite) {
    _bumpMonitor();
    onMonitorInvite?.call(invite);
  }

  /// 안 읽은 닥터 메시지 수(하단 메뉴 '홈' 표시).
  int doctorUnread = 0;

  /// 닥터 메시지가 오거나 읽히면 늘어난다. 건강 홈·닥터 화면이 이 값으로 다시 불러온다.
  int doctorVersion = 0;

  /// 새 닥터 메시지가 실시간으로 왔을 때(셸이 화면 위 알림을 띄운다).
  void Function(Map message)? onDoctorMessage;

  Future<void> refreshDoctor() async {
    try {
      doctorUnread = ((await api.get('/consultant') as Map)['unread'] as num?)?.toInt() ?? 0;
      doctorVersion += 1;
      notifyListeners();
    } catch (_) {
      // 표시용 숫자라 실패해도 다음 이벤트에서 다시 맞춘다.
    }
  }

  void _onDoctorMessage(Map message) {
    doctorUnread += 1;
    doctorVersion += 1;
    notifyListeners();
    onDoctorMessage?.call(message);
  }

  final AppSession session;
  final _subscriptions = <StreamSubscription>[];
  final _typingTimers = <String, Timer>{};

  List<Map> conversations = [];
  bool loaded = false;
  String? loadError;
  String? activeId;
  String filter = 'all';
  String query = '';
  /// 지금 화면: home(건강 홈, 첫 화면) · chats(대화) · 메뉴 화면 이름.
  String view = 'home';
  bool threadOpen = false;
  bool detailOpen = false;
  String settingsSection = 'profile';

  /// 웹처럼 이 화면에만 두는 고정·알림 끔 표시(서버에 저장하지 않음).
  final pinned = <String>{};
  final muted = <String>{};
  final typing = <String>{};

  /// 검색 칸에 초점을 줄 때(Ctrl/⌘+K, 대화 검색 단추).
  final searchFocus = FocusNode();

  ApiClient get api => session.api;

  Map? get active => conversations.cast<Map?>().firstWhere((item) => item?['id'] == activeId, orElse: () => null);
  int get unreadChats => conversations.where((item) => ((item['unreadCount'] as num?) ?? 0) > 0).length;

  @override
  void dispose() {
    LocationReporter.instance.stop();
    for (final subscription in _subscriptions) {
      subscription.cancel();
    }
    for (final timer in _typingTimers.values) {
      timer.cancel();
    }
    searchFocus.dispose();
    super.dispose();
  }

  Future<void> refresh() async {
    try {
      final data = await api.get('/conversations');
      conversations = ((data as Map)['conversations'] as List).cast<Map>().map(Map.of).toList();
      loaded = true;
      loadError = null;
      if (!conversations.any((item) => item['id'] == activeId)) activeId = conversations.isEmpty ? null : '${conversations.first['id']}';
    } catch (error) {
      loaded = true;
      loadError = '$error';
    }
    notifyListeners();
  }

  void _onMessage(Map message) {
    final chat = conversations.cast<Map?>().firstWhere((item) => item?['id'] == message['conversationId'], orElse: () => null);
    if (chat == null) {
      refresh();
      return;
    }
    chat['lastMessage'] = message['body'];
    chat['lastMessageAt'] = message['createdAt'];
    final mine = '${message['senderId']}' == session.userId;
    final visible = view == 'chats' && activeId == chat['id'] && (threadOpen || wide);
    if (!mine && !visible) chat['unreadCount'] = ((chat['unreadCount'] as num?) ?? 0) + 1;
    typing.remove('${chat['id']}');
    notifyListeners();
  }

  void _onRead(Map data) {
    final chat = conversations.cast<Map?>().firstWhere((item) => item?['id'] == data['conversationId'], orElse: () => null);
    if (chat == null) return;
    if ('${data['userId']}' == session.userId) {
      chat['unreadCount'] = 0;
    } else if (data['readAt'] is String) {
      final previous = chat['peerReadAt'];
      if (previous is! String || (data['readAt'] as String).compareTo(previous) > 0) chat['peerReadAt'] = data['readAt'];
    }
    notifyListeners();
  }

  void _onTyping(Map data) {
    if ('${data['userId']}' == session.userId) return;
    final id = '${data['conversationId']}';
    _typingTimers.remove(id)?.cancel();
    if (data['isTyping'] == true) {
      typing.add(id);
      // '입력 끝' 신호를 놓쳐도 표시가 남지 않게(웹과 같이 6초).
      _typingTimers[id] = Timer(const Duration(seconds: 6), () {
        typing.remove(id);
        notifyListeners();
      });
    } else {
      typing.remove(id);
    }
    notifyListeners();
  }

  /// 화면 폭(넓으면 목록·대화를 나란히). 셸이 그릴 때 알려 준다.
  bool wide = false;

  void setFilter(String value) {
    filter = value;
    notifyListeners();
  }

  void setQuery(String value) {
    query = value.trim();
    notifyListeners();
  }

  void selectChat(String id) {
    activeId = id;
    view = 'chats';
    threadOpen = true;
    detailOpen = false;
    final chat = active;
    if (chat != null) chat['unreadCount'] = 0;
    notifyListeners();
  }

  void closeThread() {
    threadOpen = false;
    detailOpen = false;
    notifyListeners();
  }

  /// 안심 케어 · 관계 화면으로 바로 열 때마다 늘어난다('가족' 탭이 그 구역으로 다시 열림).
  int familyOpens = 0;

  /// 헬스케어를 열 때마다 늘어난다(이미 헬스케어 화면이어도 바로가기 항목 · 카드 목록으로 다시 열림).
  int healthcareOpens = 0;

  void setView(String value) {
    // 안심 케어 · 관계 네트워크는 하단 '가족' 탭 안에 있다(그 구역으로 연다).
    if (value == 'guardian' || value == 'relations') {
      FamilyView.section = value;
      familyOpens += 1;
      value = 'family';
    }
    if (value == 'healthcare') healthcareOpens += 1;
    view = value;
    threadOpen = false;
    detailOpen = false;
    notifyListeners();
  }

  void openSettings(String section) {
    settingsSection = section;
    setView('settings');
  }

  void setSettingsSection(String section) {
    settingsSection = section;
    notifyListeners();
  }

  void toggleDetail([bool? open]) {
    detailOpen = open ?? !detailOpen;
    notifyListeners();
  }

  void togglePin(String id) {
    pinned.contains(id) ? pinned.remove(id) : pinned.add(id);
    notifyListeners();
  }

  void toggleMute(String id) {
    muted.contains(id) ? muted.remove(id) : muted.add(id);
    notifyListeners();
  }

  /// 대화 목록을 다시 받은 뒤 그 대화를 연다(증명서 그룹 채팅 · 새 대화).
  Future<void> openConversation(String id) async {
    await refresh();
    selectChat(id);
  }

  /// 사람과의 1:1 대화를 열거나 만든다(웹 openChatWith).
  Future<void> openChatWith(String userId) async {
    final conversation = await api.post('/chat/conversations/open', {'userId': userId});
    await openConversation('${(conversation as Map)['id']}');
  }

  /// 웹 renderChats의 거르기·정렬: 고정 먼저, 그다음 최근 메시지 순.
  List<Map> get visibleChats {
    final text = query.toLowerCase();
    final list = conversations.where((chat) {
      final unread = ((chat['unreadCount'] as num?) ?? 0) > 0;
      final inFilter = filter == 'all' || (filter == 'unread' && unread) || (filter == 'saved' && chat['kind'] == 'self');
      return inFilter && '${chatName(chat)} ${chat['lastMessage'] ?? ''}'.toLowerCase().contains(text);
    }).toList();
    list.sort((left, right) {
      final pin = (pinned.contains('${right['id']}') ? 1 : 0) - (pinned.contains('${left['id']}') ? 1 : 0);
      if (pin != 0) return pin;
      return '${right['lastMessageAt'] ?? ''}'.compareTo('${left['lastMessageAt'] ?? ''}');
    });
    return list;
  }
}

/// 웹 mapConversation의 제목.
String chatName(Map chat) {
  if (chat['kind'] == 'self') return '나에게 보내기';
  if (chat['kind'] == 'group') return '${chat['title'] ?? '그룹'}';
  final members = (chat['members'] as List?)?.cast<Map>() ?? const [];
  final first = members.isEmpty ? null : members.first;
  return '${first?['displayName'] ?? first?['email'] ?? '새 대화'}';
}

/// 웹 mapConversation의 상태 줄.
String chatStatus(Map chat) {
  if (chat['kind'] == 'self') return '개인 보관함';
  if (chat['kind'] == 'group') return '멤버 ${chat['memberCount'] ?? ''}명';
  final members = (chat['members'] as List?)?.cast<Map>() ?? const [];
  return '${members.isEmpty ? '계정 사용자' : members.first['email'] ?? '계정 사용자'}';
}

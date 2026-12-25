import 'package:flutter/widgets.dart';

String two(int value) => value.toString().padLeft(2, '0');

DateTime? parseTime(dynamic value) => value is String ? DateTime.tryParse(value)?.toLocal() : null;

/// 대화 목록 시각: 오늘이면 14:05, 올해면 12. 3., 그 외 2025. 12. 3.
String listTime(dynamic value) {
  final time = parseTime(value);
  if (time == null) return '';
  final now = DateTime.now();
  if (time.year == now.year && time.month == now.month && time.day == now.day) return '${two(time.hour)}:${two(time.minute)}';
  if (time.year == now.year) return '${time.month}. ${time.day}.';
  return '${time.year}. ${time.month}. ${time.day}.';
}

String clockTime(dynamic value) {
  final time = parseTime(value);
  return time == null ? '' : '${two(time.hour)}:${two(time.minute)}';
}

String dateText(dynamic value) {
  final time = parseTime(value);
  return time == null ? '' : '${time.year}. ${time.month}. ${time.day}.';
}

/// 소식 시각: 방금 · N분 전 · N시간 전 · N일 전 · 날짜
String relativeTime(dynamic value) {
  final time = parseTime(value);
  if (time == null) return '';
  final diff = DateTime.now().difference(time);
  if (diff.inMinutes < 1) return '방금';
  if (diff.inHours < 1) return '${diff.inMinutes}분 전';
  if (diff.inDays < 1) return '${diff.inHours}시간 전';
  if (diff.inDays < 7) return '${diff.inDays}일 전';
  return dateText(value);
}

const relationKinds = {'family': '가족', 'friend': '친구·모임', 'class': '학급', 'work': '직장', 'other': '기타'};

const familyTiers = {
  'grandparents': '조부모', 'parents': '부모', 'parents-in-law': '배우자의 부모', 'aunts-uncles': '삼촌·고모·이모',
  'spouse': '배우자', 'siblings': '형제자매', 'siblings-in-law': '형제자매의 배우자', 'cousins': '사촌',
  'children': '자녀', 'children-in-law': '자녀의 배우자', 'nieces-nephews': '조카', 'grandchildren': '손주',
};

const audiences = {'friends': '친구', 'extended': '친구의 친구', 'public': '전체'};

/// 생년월일 6자리(YYMMDD)를 읽기 좋게.
/// 9139 → 9,139
String comma(num value) => value.round().toString().replaceAllMapped(RegExp(r'\B(?=(\d{3})+$)'), (_) => ',');

String birthText(dynamic value) {
  final text = '${value ?? ''}';
  if (RegExp(r'^\d{8}$').hasMatch(text)) return '${text.substring(0, 4)}. ${text.substring(4, 6)}. ${text.substring(6)}.';
  if (text.length != 6) return text;
  return '${text.substring(0, 2)}. ${text.substring(2, 4)}. ${text.substring(4, 6)}.';
}

String genderText(dynamic value) => value == 'male' ? '남' : value == 'female' ? '여' : '-';

/// 1:1 대화는 서버가 title을 비워 두므로 상대 이름을 쓴다.
String conversationTitle(Map conversation) {
  final title = conversation['title'];
  if (title is String && title.trim().isNotEmpty) return title;
  final members = (conversation['members'] as List?)?.whereType<Map>().toList() ?? const [];
  final names = members.map((member) => '${member['displayName'] ?? member['name'] ?? member['email'] ?? ''}').where((name) => name.isNotEmpty);
  return names.isEmpty ? '대화' : names.join(', ');
}

// ---------- 웹(ko-KR toLocale…)과 같은 표기 ----------
const _weekdays = ['월', '화', '수', '목', '금', '토', '일'];

/// 14:05 → "오후 02:05" (웹 formatMessageTime)
String koTime(dynamic value) {
  final time = parseTime(value);
  if (time == null) return '';
  final hour = time.hour % 12 == 0 ? 12 : time.hour % 12;
  return '${time.hour < 12 ? '오전' : '오후'} ${two(hour)}:${two(time.minute)}';
}

/// 대화 목록 시각(웹 formatListTime): 오늘 → 시각, 6일 안 → 요일, 올해 → 12. 9., 그 외 → 25. 12. 9.
String webListTime(dynamic value) {
  final time = parseTime(value);
  if (time == null) return '';
  final now = DateTime.now();
  if (time.year == now.year && time.month == now.month && time.day == now.day) return koTime(value);
  if (now.difference(time).inMilliseconds < 6 * 24 * 60 * 60 * 1000) return _weekdays[time.weekday - 1];
  if (time.year == now.year) return '${time.month}. ${time.day}.';
  return '${two(time.year % 100)}. ${time.month}. ${time.day}.';
}

/// 대화 날짜 구분선(웹 formatMessageDay): "오늘 · 12월 10일 (목)"
String messageDay(dynamic value) {
  final time = parseTime(value);
  if (time == null) return '';
  final now = DateTime.now();
  final today = DateTime(now.year, now.month, now.day);
  final day = DateTime(time.year, time.month, time.day);
  final label = '${time.month}월 ${time.day}일 (${_weekdays[time.weekday - 1]})';
  if (day == today) return '오늘 · $label';
  if (day == today.subtract(const Duration(days: 1))) return '어제 · $label';
  return time.year == now.year ? label : '${time.year}년 ${time.month}월 ${time.day}일';
}

/// "2026년 12월 10일" (웹 fmtDate)
String longDate(dynamic value) {
  final time = parseTime(value);
  return time == null ? '' : '${time.year}년 ${time.month}월 ${time.day}일';
}

/// "12. 10. 오후 06:00" (웹 fmtDateTime)
String dateTimeShort(dynamic value) {
  final time = parseTime(value);
  return time == null ? '' : '${time.month}. ${time.day}. ${koTime(value)}';
}

/// 아바타 머리글자(웹 avatarInitials): 낱말 두 개의 첫 글자.
String initialsOf(String? name) {
  final words = (name ?? '').trim().split(RegExp(r'\s+')).where((word) => word.isNotEmpty).take(2);
  final text = words.map((word) => word.characters.first).join().toUpperCase();
  return text.isEmpty ? '?' : text;
}

import 'package:flutter/foundation.dart';
import 'package:flutter_contacts/flutter_contacts.dart';

/// 휴대폰에 저장된 연락처 읽기(웹 device/contacts.js와 같은 규칙). 읽은 목록은 /contacts/sync로만 보낸다.
/// 앱(Android·iOS)에서만 읽을 수 있고, 웹에서는 null(직접 입력 안내).
class DeviceContacts {
  static const maxContacts = 5000;

  static String? get provider =>
      !kIsWeb && (defaultTargetPlatform == TargetPlatform.android || defaultTargetPlatform == TargetPlatform.iOS) ? 'native' : null;

  static bool get canAutoSync => provider == 'native';

  /// 서버 형식(/^[0-9+\-\s]{7,20}$/)에 맞게 다듬는다. 숫자가 7개 미만이면 버린다.
  static String? cleanPhone(String raw) {
    final value = raw
        .replaceAll(RegExp(r'[().]'), ' ')
        .replaceAll(RegExp(r'[^\d+\-\s]'), '')
        .replaceAll(RegExp(r'\s+'), ' ')
        .trim();
    if (value.replaceAll(RegExp(r'\D'), '').length < 7 || !RegExp(r'^[0-9+\-\s]{7,20}$').hasMatch(value)) return null;
    return value;
  }

  /// 권한을 묻고 연락처를 읽어 [{displayName, phone}]로(번호 기준 중복 제거). 거부되면 오류.
  static Future<List<Map<String, String>>> read() async {
    if (provider == null) throw '이 기기에서는 휴대폰 연락처를 읽을 수 없습니다.';
    final status = await FlutterContacts.permissions.request(PermissionType.read);
    if (status != PermissionStatus.granted && status != PermissionStatus.limited) throw '연락처 권한이 거부되었습니다.';
    final contacts = await FlutterContacts.getAll(properties: {ContactProperty.name, ContactProperty.phone});
    final seen = <String>{};
    final entries = <Map<String, String>>[];
    for (final contact in contacts) {
      final name = (contact.displayName ?? '').trim();
      for (final raw in contact.phones) {
        final phone = cleanPhone(raw.number);
        if (phone == null) continue;
        final key = phone.replaceAll(RegExp(r'\D'), '').replaceFirst(RegExp(r'^82'), '0');
        if (!seen.add(key)) continue;
        entries.add({if (name.isNotEmpty) 'displayName': name.length > 64 ? name.substring(0, 64) : name, 'phone': phone});
        if (entries.length >= maxContacts) return entries;
      }
    }
    return entries;
  }
}

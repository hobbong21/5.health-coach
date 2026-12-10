/// 웹: 휴대폰 건강 데이터를 읽을 수 없다.
class DeviceHealth {
  static bool get supported => false;
  static String? get source => null;
  static String get label => '휴대폰 건강 데이터';

  /// 날짜(YYYY-MM-DD)별 {date, steps, activeMinutes, sleepMinutes}. 웹에서는 늘 null.
  static Future<List<Map<String, Object?>>?> readDays(int days) async => null;

  /// 스마트워치 원자료. 웹에서는 늘 null.
  static Future<List<Map<String, Object?>>?> readSamples(int days) async => null;
}

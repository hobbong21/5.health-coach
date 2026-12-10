import 'dart:io';

import 'package:health/health.dart';

/// 안드로이드(Health Connect)·iOS(건강 앱)에서 읽기 권한만 받아 최근 며칠을 날짜별로 모은다.
/// 수면은 '깬 날' 기준으로 센다(어젯밤 잠은 오늘 날짜).
class DeviceHealth {
  static bool get supported => Platform.isAndroid || Platform.isIOS;
  static String? get source => Platform.isAndroid ? 'health_connect' : Platform.isIOS ? 'healthkit' : null;
  static String get label => Platform.isIOS ? '건강 앱' : 'Health Connect';

  static String _day(DateTime time) =>
      '${time.year.toString().padLeft(4, '0')}-${time.month.toString().padLeft(2, '0')}-${time.day.toString().padLeft(2, '0')}';

  /// 권한을 거절하거나 Health Connect가 없으면 null.
  static Future<List<Map<String, Object?>>?> readDays(int days) async {
    if (!supported) return null;
    final health = Health();
    await health.configure();
    if (Platform.isAndroid && await health.getHealthConnectSdkStatus() != HealthConnectSdkStatus.sdkAvailable) {
      await health.installHealthConnect();
      return null;
    }
    final types = [HealthDataType.STEPS, HealthDataType.SLEEP_ASLEEP, if (health.isDataTypeAvailable(HealthDataType.EXERCISE_TIME)) HealthDataType.EXERCISE_TIME];
    if (!await health.requestAuthorization(types, permissions: [for (final _ in types) HealthDataAccess.READ])) return null;

    final now = DateTime.now();
    final today = DateTime(now.year, now.month, now.day);
    final result = <String, Map<String, Object?>>{};
    for (var index = 0; index < days; index++) {
      final start = today.subtract(Duration(days: index));
      final end = index == 0 ? now : start.add(const Duration(days: 1));
      final steps = await health.getTotalStepsInInterval(start, end);
      result[_day(start)] = {'date': _day(start), 'steps': steps};
    }
    final points = health.removeDuplicates(await health.getHealthDataFromTypes(
      types: types.where((type) => type != HealthDataType.STEPS).toList(),
      startTime: today.subtract(Duration(days: days)).subtract(const Duration(hours: 12)),
      endTime: now,
    ));
    for (final point in points) {
      final minutes = point.dateTo.difference(point.dateFrom).inMinutes;
      if (minutes <= 0) continue;
      final day = result[_day(point.dateTo)];
      if (day == null) continue;
      final key = point.type == HealthDataType.SLEEP_ASLEEP ? 'sleepMinutes' : 'activeMinutes';
      day[key] = ((day[key] as int?) ?? 0) + minutes;
    }
    return [
      for (final day in result.values)
        {
          ...day,
          if (day['sleepMinutes'] != null) 'sleepMinutes': (day['sleepMinutes'] as int).clamp(0, 1440),
          if (day['activeMinutes'] != null) 'activeMinutes': (day['activeMinutes'] as int).clamp(0, 1440),
        },
    ].where((day) => (day['steps'] as int? ?? 0) > 0 || day['sleepMinutes'] != null || day['activeMinutes'] != null).toList();
  }

  /// 스마트워치·휴대폰이 남긴 원자료(심박 · 심박변이도 · 산소포화도 · 수면 단계 · 혈압 · 혈당 · 체중 · 운동 등).
  /// 서버 /api/care/wearable/sync 형식으로 바꾼다. 권한을 거절하면 null.
  static Future<List<Map<String, Object?>>?> readSamples(int days) async {
    if (!supported) return null;
    final health = Health();
    await health.configure();
    if (Platform.isAndroid && await health.getHealthConnectSdkStatus() != HealthConnectSdkStatus.sdkAvailable) return null;
    const map = {
      HealthDataType.HEART_RATE: 'heart_rate',
      HealthDataType.RESTING_HEART_RATE: 'resting_heart_rate',
      HealthDataType.HEART_RATE_VARIABILITY_SDNN: 'hrv',
      HealthDataType.HEART_RATE_VARIABILITY_RMSSD: 'hrv',
      HealthDataType.BLOOD_OXYGEN: 'spo2',
      HealthDataType.RESPIRATORY_RATE: 'respiratory_rate',
      HealthDataType.BODY_TEMPERATURE: 'body_temperature',
      HealthDataType.BLOOD_PRESSURE_SYSTOLIC: 'blood_pressure',
      HealthDataType.BLOOD_GLUCOSE: 'blood_glucose',
      HealthDataType.WEIGHT: 'weight',
      HealthDataType.BODY_FAT_PERCENTAGE: 'body_fat',
      HealthDataType.DISTANCE_DELTA: 'distance',
      HealthDataType.DISTANCE_WALKING_RUNNING: 'distance',
      HealthDataType.ACTIVE_ENERGY_BURNED: 'active_energy',
      HealthDataType.SLEEP_LIGHT: 'sleep_light',
      HealthDataType.SLEEP_DEEP: 'sleep_deep',
      HealthDataType.SLEEP_REM: 'sleep_rem',
      HealthDataType.SLEEP_AWAKE: 'sleep_awake',
      HealthDataType.WORKOUT: 'workout',
    };
    final types = [
      for (final type in map.keys) if (health.isDataTypeAvailable(type)) type,
      if (health.isDataTypeAvailable(HealthDataType.BLOOD_PRESSURE_DIASTOLIC)) HealthDataType.BLOOD_PRESSURE_DIASTOLIC,
    ];
    if (!await health.requestAuthorization(types, permissions: [for (final _ in types) HealthDataAccess.READ])) return null;
    final now = DateTime.now();
    final points = health.removeDuplicates(await health.getHealthDataFromTypes(
      types: types,
      startTime: now.subtract(Duration(days: days)),
      endTime: now,
    ));
    double? number(HealthDataPoint point) {
      final value = point.value;
      return value is NumericHealthValue ? value.numericValue.toDouble() : null;
    }

    // 혈압: 같은 시각의 이완기 값을 짝지어 한 건으로.
    final diastolic = {
      for (final point in points.where((point) => point.type == HealthDataType.BLOOD_PRESSURE_DIASTOLIC)) point.dateFrom.millisecondsSinceEpoch: number(point),
    };
    final samples = <Map<String, Object?>>[];
    for (final point in points) {
      final type = map[point.type];
      if (type == null) continue;
      final minutes = point.dateTo.difference(point.dateFrom).inMinutes.toDouble();
      var value = type.startsWith('sleep_') || type == 'workout' ? minutes : number(point);
      if (value == null) continue;
      // iOS는 산소포화도·체지방을 0~1 비율로 줄 때가 있다.
      if ((type == 'spo2' || type == 'body_fat') && value <= 1) value *= 100;
      samples.add({
        'type': type,
        'value': double.parse(value.toStringAsFixed(2)),
        if (type == 'blood_pressure') 'value2': diastolic[point.dateFrom.millisecondsSinceEpoch],
        'start': point.dateFrom.toUtc().toIso8601String(),
        'end': point.dateTo.toUtc().toIso8601String(),
        'device': point.deviceModel ?? (point.sourceName.isEmpty ? null : point.sourceName),
        'uid': point.uuid.isEmpty ? '${point.type.name}-${point.dateFrom.millisecondsSinceEpoch}-${point.sourceId}' : point.uuid,
      });
    }
    return samples;
  }
}

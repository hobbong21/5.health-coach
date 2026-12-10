import 'dart:async';
import 'dart:typed_data';

import 'ocr/engine_stub.dart'
    if (dart.library.js_interop) 'ocr/engine_web.dart'
    if (dart.library.io) 'ocr/engine_io.dart' as engine;

// 신분증 사진에서 이름·생년월일·성별을 이 기기 안에서 읽는다(웹 device/id-ocr.js를 옮김).
// - 웹: 같은 서버의 vendor/tesseract/(tesseract.js·한국어 데이터). 앱: 기기 안의 ML Kit 한국어 인식.
// - 사진은 서버로 보내지 않는다. 인식한 전체 글자(주민번호 뒷자리·주소 포함)는 여기서만 쓰고 버리고,
//   밖으로 내보내는 값은 이름·YYMMDD·성별뿐이다.

class IdOcrResult {
  const IdOcrResult({this.name, this.birth, this.gender});
  final String? name;
  final String? birth;
  final String? gender;
}

/// 인식 한 번. cancel()을 부르면 엔진을 바로 멈춘다(결과는 'cancelled' 오류).
class OcrJob {
  OcrJob(this.result, this._cancel);
  final Future<IdOcrResult> result;
  final void Function() _cancel;
  void cancel() => _cancel();
}

class IdOcr {
  static bool get available => engine.ocrAvailable;

  static OcrJob recognize(Uint8List photo, String type, void Function(double progress) onProgress) {
    final job = engine.recognizeText(photo, onProgress);
    return OcrJob(job.$1.then((text) => parseIdText(text, type)), job.$2);
  }
}

// 주민등록번호(주민등록증·운전면허증): YYMMDD-G … 뒷자리는 첫 숫자(성별)만 본다.
final _rrn = RegExp(r'(\d{2})(\d{2})(\d{2})[-–—~=]([1-8])');
// 여권 기계판독줄 2번째 줄: 여권번호(9) 검증(1) 국가(3) 생년월일(6) 검증(1) 성별(1)
final _mrzLine2 = RegExp(r'[A-Z0-9<]{9}[0-9<]([A-Z<]{3})(\d{6})[0-9<]([MF<])');
final _mrzLine1 = RegExp(r'^P[A-Z<][A-Z<]{3}([A-Z<]+)$');

// 이름이 아닌 한글 낱말(카드 제목·항목명·발급 기관)
const _notNames = {
  '주민등록증', '운전면허증', '자동차운전면허증', '대한민국', '여권', '여권번호', '성명', '이름', '한글성명', '주소', '발급일',
  '발급기관', '기간', '갱신기간', '적성검사', '조건', '면허번호', '종류', '국적', '성별', '생년월일', '기간만료일', '외교부',
  '외교부장관', '경찰청장', '시장', '군수', '구청장', '도지사', '특별시', '광역시', '재외국민', '암호일련번호', '보통', '대형',
};
// 기관명은 빼고, 지명 끝말(동·구·도…)은 이름 끝 글자와 겹치므로(홍길동·김민구) 점수만 깎는다.
final _agencySuffix = RegExp(r'(특별시|광역시|자치시|자치도|청장|구청|시청|경찰청|장관)$');
final _placeSuffix = RegExp(r'(시|도|군|구|동|읍|면|리|로|길)$');

bool validBirth(String yymmdd) {
  if (!RegExp(r'^\d{6}$').hasMatch(yymmdd)) return false;
  final mm = int.parse(yymmdd.substring(2, 4));
  final dd = int.parse(yymmdd.substring(4, 6));
  const days = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return mm >= 1 && mm <= 12 && dd >= 1 && dd <= days[mm - 1];
}

// 숫자 자리에 자주 섞이는 글자를 숫자로 고친 사본(이름 찾기에는 원문을 쓴다)
String _digitize(String line) => line
    .replaceAll(RegExp('[Oo]'), '0')
    .replaceAll(RegExp(r'[Il|!]'), '1')
    .replaceAll('S', '5')
    .replaceAll('B', '8')
    .replaceAll(RegExp(r'\s+'), '');

List<({String name, int score, int index})> _nameCandidates(List<String> lines, int rrnIndex) {
  final found = <({String name, int score, int index})>[];
  for (var index = 0; index < lines.length; index++) {
    final raw = lines[index];
    // "홍 길 동 (洪吉東)"처럼 띄어 인식된 이름을 붙이고 괄호 안은 버린다. 괄호가 있으면 한자 병기로 본다.
    final parts = raw.split(RegExp(r'[(（\[]'));
    final head = parts.first;
    if (RegExp(r'\d').hasMatch(head)) continue; // 주소·번호 줄
    final hasHanja = parts.length > 1 || RegExp(r'[一-鿿]').hasMatch(raw);
    final compact = head.replaceAll(RegExp(r'\s+'), '').replaceFirst(RegExp(r'^(한글성명|성명|이름)[:：]?'), '');
    if (!RegExp(r'^[가-힣]{2,5}$').hasMatch(compact)) continue;
    final name = compact;
    if (_notNames.contains(name) || _agencySuffix.hasMatch(name)) continue;
    var score = 0;
    if (hasHanja) score += 3;
    if (_placeSuffix.hasMatch(name) && !hasHanja) score -= 2;
    if (RegExp('(성명|이름)').hasMatch(raw) || (index > 0 && RegExp(r'(성명|이름)\s*$').hasMatch(lines[index - 1]))) score += 2;
    if (rrnIndex >= 0 && index < rrnIndex && rrnIndex - index <= 2) score += 2;
    if (name.length >= 2 && name.length <= 4) score += 1;
    found.add((name: name, score: score, index: index));
  }
  found.sort((a, b) => a.score != b.score ? b.score - a.score : a.index - b.index);
  return found;
}

({String? birth, String? gender, String? romanName})? _fromMrz(List<String> lines) {
  final compact = lines.map((line) => line.replaceAll(RegExp(r'\s+'), '').toUpperCase().replaceAll(RegExp('[«‹]'), '<')).toList();
  for (var index = 0; index < compact.length; index++) {
    final line2 = _mrzLine2.firstMatch(compact[index]);
    if (line2 == null) continue;
    final birth = line2[2]!;
    final gender = line2[3] == 'M' ? 'male' : line2[3] == 'F' ? 'female' : null;
    final line1 = index > 0 ? _mrzLine1.firstMatch(compact[index - 1]) : null;
    final roman = line1?[1]!.split('<<').map((part) => part.replaceAll('<', ' ').trim()).where((part) => part.isNotEmpty).join(' ');
    return (birth: validBirth(birth) ? birth : null, gender: gender, romanName: roman == null || roman.isEmpty ? null : roman);
  }
  return null;
}

/// 인식한 글자 전체 → 이름·생년월일·성별. 찾지 못한 항목은 null.
IdOcrResult parseIdText(String text, [String type = 'idcard']) {
  final lines = text.split(RegExp(r'\r?\n')).map((line) => line.trim()).where((line) => line.isNotEmpty).toList();
  String? birth;
  String? gender;
  var rrnIndex = -1;
  for (var index = 0; index < lines.length && rrnIndex < 0; index++) {
    final match = _rrn.firstMatch(_digitize(lines[index]));
    if (match == null) continue;
    final candidate = '${match[1]}${match[2]}${match[3]}';
    if (!validBirth(candidate)) continue;
    birth = candidate;
    gender = '1357'.contains(match[4]!) ? 'male' : 'female';
    rrnIndex = index;
  }
  String? romanName;
  if (birth == null || type == 'passport') {
    final mrz = _fromMrz(lines);
    if (mrz != null) {
      birth ??= mrz.birth;
      gender ??= mrz.gender;
      romanName = mrz.romanName;
    }
  }
  final candidates = _nameCandidates(lines, rrnIndex);
  return IdOcrResult(name: candidates.isNotEmpty ? candidates.first.name : romanName, birth: birth, gender: gender);
}

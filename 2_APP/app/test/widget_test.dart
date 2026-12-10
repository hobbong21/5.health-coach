import 'package:flutter_test/flutter_test.dart';
import 'package:gpass/core/format.dart';

void main() {
  test('생년월일 6자리를 읽기 좋게 바꾼다', () {
    expect(birthText('950315'), '95. 03. 15.');
    expect(genderText('female'), '여');
  });

  test('관계 종류 이름', () {
    expect(relationKinds['family'], '가족');
    expect(familyTiers['siblings'], '형제자매');
  });
}

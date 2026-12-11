import 'dart:convert';
import 'dart:ui' show ImageByteFormat;

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:http/http.dart' as http;
import 'package:pdf/pdf.dart';
import 'package:pdf/widgets.dart' as pw;
import 'package:printing/printing.dart';
import 'package:qr_flutter/qr_flutter.dart';

import '../../core/config.dart';
import '../../core/format.dart';
import '../../widgets/common.dart';

// 증명서 모양(웹 certificate-views.js를 옮김). 실제 증명서의 구성 요소를 따른다:
//   가족증 = 가족관계 확인서(발행번호 · 구분/성명/출생연월일/성별 표 · 증명 문구 · 발급일 · 진위 확인 정보)
//   학급증 = 학급 구성원 확인서(학급명 · 역할/성명 표 · 확인 문구)
//   동호회증 = 회원증 카드(사진 · 회원번호 · 발급일) + 회원 명부
// 정부 서식·직인·기관명은 흉내 내지 않고 모든 문서에 "법적 효력 없음"을 적는다(소유자 결정 2026-10-19).
// 다른 구성원의 생년월일·성별은 싣지 않고 본인 칸만 본인 카드(Self ID)에서 채운다.

const _kindCode = {'family': 'F', 'class': 'S', 'club': 'C', 'company': 'W'};
const kindStyles = {
  'family': (doc: '가족관계 확인서', label: '가족증', color: Color(0xFFE26D85), deep: Color(0xFFB8445F)),
  'class': (doc: '학급 구성원 확인서', label: '학급증', color: Color(0xFF4C7FE8), deep: Color(0xFF2F57B8)),
  'club': (doc: '회원증', label: '동호회증', color: Color(0xFFE89A2E), deep: Color(0xFFC4651D)),
  'company': (doc: '재직 확인서', label: '사원증', color: Color(0xFF2BA57A), deep: Color(0xFF1C7A59)),
};
const _kindNames = {'family': '가족증', 'class': '학급증', 'club': '동호회증', 'company': '사원증'};

String _pad(int value) => value.toString().padLeft(2, '0');
String _ymd(String? iso) {
  final time = parseTime(iso);
  return time == null ? '' : '${time.year}${_pad(time.month)}${_pad(time.day)}';
}

String _longDate(String? iso) {
  final time = parseTime(iso);
  return time == null ? '' : '${time.year}년 ${_pad(time.month)}월 ${_pad(time.day)}일';
}

String _dotDate(String? iso) {
  final time = parseTime(iso);
  return time == null ? '—' : '${time.year}.${_pad(time.month)}.${_pad(time.day)}.';
}

String _birthText(String? yymmdd) =>
    yymmdd == null || yymmdd.length != 6 ? '—' : '${yymmdd.substring(0, 2)}년 ${yymmdd.substring(2, 4)}월 ${yymmdd.substring(4, 6)}일';

/// 발행번호: 서버 값, 없으면 같은 규칙(`GP-<종류>-<발급일>-<id 앞 8자>`).
String serialOf(Map cert) =>
    '${cert['serial'] ?? 'GP-${_kindCode[cert['kind']] ?? 'X'}-${_ymd(cert['issuedAt'] as String?)}-${'${cert['id']}'.replaceAll('-', '').substring(0, 8).toUpperCase()}'}';

/// 증명서 고유 QR: 검증 링크(`/?verify=<id>`).
String verifyUrl(Map cert) => '${AppConfig.baseUrl}/?verify=${Uri.encodeQueryComponent('${cert['id']}')}';

String certTitle(Map cert) {
  final custom = '${cert['customTitle'] ?? ''}';
  return custom.isNotEmpty ? custom : '${cert['title'] ?? kindStyles[cert['kind']]?.label ?? '증명서'}';
}

List<Map> _members(Map cert) => ((cert['members'] as List?) ?? const []).cast<Map>();
List<Map> _others(Map cert) => _members(cert).where((member) => member['relation'] != '본인').toList();

({String name, String? birth, String gender}) _selfRow(Map cert, Map? selfId) {
  final me = _members(cert).cast<Map?>().firstWhere((member) => member?['relation'] == '본인', orElse: () => null);
  return (
    name: '${selfId?['name'] ?? me?['name'] ?? '본인'}',
    birth: selfId?['birth'] as String?,
    gender: selfId == null ? '—' : (selfId['gender'] == 'female' ? '여' : '남'),
  );
}

String _initials(String name) {
  final chars = name.characters.toList();
  return chars.length > 2 ? chars.sublist(1, 3).join() : chars.join();
}

class CertQr extends StatelessWidget {
  const CertQr(this.cert, {super.key, this.size = 72});
  final Map cert;
  final double size;

  @override
  Widget build(BuildContext context) => Semantics(
        label: '${certTitle(cert)} 검증 QR 코드',
        child: Container(
          color: Colors.white,
          padding: const EdgeInsets.all(3),
          child: QrImageView(data: verifyUrl(cert), size: size, padding: EdgeInsets.zero, errorCorrectionLevel: QrErrorCorrectLevel.M),
        ),
      );
}

/// 발급한 증명서 목록의 카드(웹 cert-wallet).
class CertWalletCard extends StatelessWidget {
  const CertWalletCard({super.key, required this.cert, required this.selfId, required this.open, required this.onTap});
  final Map cert;
  final Map? selfId;
  final bool open;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    final style = kindStyles[cert['kind']] ?? kindStyles['club']!;
    final me = _selfRow(cert, selfId);
    final people = _members(cert).map((member) => member['relation'] == '본인' ? me.name : '${member['name'] ?? ''}').toList();
    return Material(
      color: Colors.white,
      elevation: open ? 4 : 1,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(14),
        side: BorderSide(color: open ? style.color : Colors.black12, width: open ? 2 : 1),
      ),
      clipBehavior: Clip.antiAlias,
      child: InkWell(
        onTap: onTap,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
            decoration: BoxDecoration(gradient: LinearGradient(colors: [style.color, style.deep])),
            child: Row(children: [
              const _Mark(),
              const SizedBox(width: 8),
              Text(style.label, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w600)),
              const Spacer(),
              Text(style.doc, style: const TextStyle(color: Colors.white70, fontSize: 12)),
            ]),
          ),
          Padding(
            padding: const EdgeInsets.all(14),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(certTitle(cert), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600, color: Colors.black87)),
                  const SizedBox(height: 8),
                  SizedBox(
                    height: 28,
                    child: Stack(children: [
                      for (var i = 0; i < people.length.clamp(0, 6); i++)
                        Positioned(
                          left: i * 20.0,
                          child: Container(
                            width: 28,
                            height: 28,
                            alignment: Alignment.center,
                            decoration: BoxDecoration(
                              color: i == 5 ? Colors.grey.shade600 : style.color,
                              shape: BoxShape.circle,
                              border: Border.all(color: Colors.white, width: 2),
                            ),
                            child: Text(i == 5 ? '+${people.length - 5}' : _initials(people[i]),
                                style: const TextStyle(color: Colors.white, fontSize: 8.5, fontWeight: FontWeight.w600, height: 1)),
                          ),
                        ),
                    ]),
                  ),
                  const SizedBox(height: 8),
                  Text('구성원 ${people.length}명 · 모두 상호 수락', style: const TextStyle(fontSize: 12.5, color: Colors.black54)),
                  Text('${_dotDate(cert['issuedAt'] as String?)} 발급 · ${serialOf(cert)}', style: const TextStyle(fontSize: 12, color: Colors.black45)),
                ]),
              ),
              CertQr(cert, size: 64),
            ]),
          ),
          Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 8),
            color: style.color.withValues(alpha: .08),
            child: Row(children: [
              const Expanded(child: Text('헬스케어커넥트 상호 인증 · 법적 효력 없음', style: TextStyle(fontSize: 12, color: Colors.black54))),
              Text('열기 →', style: TextStyle(color: style.deep, fontWeight: FontWeight.w600)),
            ]),
          ),
        ]),
      ),
    );
  }
}

class _Mark extends StatelessWidget {
  const _Mark();

  @override
  Widget build(BuildContext context) => SizedBox(
        width: 18,
        height: 18,
        child: GridView.count(
          crossAxisCount: 2,
          mainAxisSpacing: 2,
          crossAxisSpacing: 2,
          physics: const NeverScrollableScrollPhysics(),
          children: List.generate(4, (_) => Container(decoration: BoxDecoration(color: Colors.white, borderRadius: BorderRadius.circular(2)))),
        ),
      );
}

/// 증명서 문서 한 장(웹 render). 종이 모양이라 다크 모드에서도 흰 바탕.
class CertDocument extends StatelessWidget {
  const CertDocument({super.key, required this.cert, required this.selfId});
  final Map cert;
  final Map? selfId;

  @override
  Widget build(BuildContext context) {
    final kind = cert['kind'];
    final body = kind == 'family' ? _family() : kind == 'class' ? _class() : _club();
    return Theme(
      data: ThemeData.light(useMaterial3: true).copyWith(textTheme: ThemeData.light().textTheme.apply(fontFamily: 'NotoSansKR')),
      child: DefaultTextStyle(
        style: const TextStyle(fontFamily: 'NotoSansKR', color: Color(0xFF1D2230), fontSize: 13.5),
        child: Container(
          padding: const EdgeInsets.all(22),
          decoration: BoxDecoration(color: Colors.white, border: Border.all(color: const Color(0xFFCCD2DC)), borderRadius: BorderRadius.circular(4)),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [...body, const SizedBox(height: 12), _legal()]),
        ),
      ),
    );
  }

  Widget _head() => Row(children: [
        const _DarkMark(),
        const Spacer(),
        Text('발행번호 ${serialOf(cert)}', style: const TextStyle(fontSize: 12, color: Color(0xFF4A5263))),
      ]);

  Widget _title(String text, String subtitle) => Column(children: [
        const SizedBox(height: 14),
        Text(text, textAlign: TextAlign.center, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w600, letterSpacing: 2)),
        const SizedBox(height: 4),
        Text(subtitle, textAlign: TextAlign.center, style: const TextStyle(fontSize: 12.5, color: Color(0xFF8A92A3))),
        const SizedBox(height: 16),
      ]);

  Widget _table(String? caption, List<String> headers, List<List<String>> rows, {Set<int> muted = const {}}) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (caption != null) Padding(padding: const EdgeInsets.only(bottom: 4), child: Text(caption, style: const TextStyle(fontWeight: FontWeight.w600))),
          Table(
            border: TableBorder.all(color: const Color(0xFFCCD2DC)),
            children: [
              TableRow(
                decoration: const BoxDecoration(color: Color(0xFFF2F4F7)),
                children: [for (final header in headers) _cell(header, bold: true)],
              ),
              for (final row in rows)
                TableRow(children: [for (var i = 0; i < row.length; i++) _cell(row[i], muted: muted.contains(i) && row[i] == '비공개')]),
            ],
          ),
        ]),
      );

  Widget _cell(String text, {bool bold = false, bool muted = false}) => Padding(
        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 7),
        child: Text(text,
            textAlign: TextAlign.center,
            style: TextStyle(fontSize: 12.5, fontWeight: bold ? FontWeight.w600 : null, color: muted ? const Color(0xFF8A92A3) : null)),
      );

  Widget _statement(String text) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 10),
        child: Text(text, textAlign: TextAlign.center, style: const TextStyle(fontSize: 14.5, fontWeight: FontWeight.w500)),
      );

  Widget _foot(String sealLabel) => Wrap(
        alignment: WrapAlignment.spaceBetween,
        crossAxisAlignment: WrapCrossAlignment.center,
        runSpacing: 10,
        children: [
          Text(_longDate(cert['issuedAt'] as String?), style: const TextStyle(fontWeight: FontWeight.w500)),
          Row(mainAxisSize: MainAxisSize.min, children: [
            const Text('헬스케어커넥트 관계 인증 '),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              decoration: BoxDecoration(border: Border.all(color: const Color(0xFFD0453D), width: 1.6), borderRadius: BorderRadius.circular(6)),
              child: Column(children: [
                const Text('GPASS', style: TextStyle(color: Color(0xFFD0453D), fontWeight: FontWeight.w700, fontSize: 11)),
                Text(sealLabel, style: const TextStyle(color: Color(0xFFD0453D), fontSize: 9)),
              ]),
            ),
          ]),
          Row(mainAxisSize: MainAxisSize.min, children: [
            CertQr(cert, size: 64),
            const SizedBox(width: 8),
            Text('QR로 진위 확인\n${serialOf(cert)}', style: const TextStyle(fontSize: 11, color: Color(0xFF4A5263))),
          ]),
        ],
      );

  Widget _legal() {
    final did = '${cert['did'] ?? ''}';
    final shortDid = did.length > 24 ? '${did.substring(0, 18)}…${did.substring(did.length - 6)}' : did;
    return Text(
      '진위 확인: 발행번호${did.isNotEmpty ? ' · DID $shortDid' : ''} · 이 문서는 헬스케어커넥트 서비스 안에서 서로 수락한 관계를 보여 주는 확인서이며, 법적 효력이 있는 공문서가 아닙니다.',
      style: const TextStyle(fontSize: 11, color: Color(0xFF8A92A3), height: 1.5),
    );
  }

  List<Widget> _family() {
    final me = _selfRow(cert, selfId);
    final custom = '${cert['customTitle'] ?? ''}';
    return [
      _head(),
      _title('가족관계 확인서', '헬스케어커넥트 상호 인증 기반${custom.isNotEmpty ? ' · $custom' : ''}'),
      _table('본인', ['구분', '성명', '출생연월일', '성별', '확인 근거'], [
        ['본인', me.name, _birthText(me.birth), me.gender, selfId != null ? '본인 카드(본인 입력)' : '—'],
      ]),
      _table('가족', ['구분', '성명', '출생연월일', '성별', '상호 인증일'], [
        for (final member in _others(cert))
          ['${member['relation'] ?? '가족'}', '${member['name'] ?? ''}', '비공개', '비공개', _dotDate(member['confirmedAt'] as String?)],
      ], muted: {2, 3}),
      _statement('위 사람들은 헬스케어커넥트에서 서로 가족 관계를 수락하였음을 확인합니다.'),
      _foot('관계 인증'),
      const SizedBox(height: 10),
      const Text('다른 구성원의 생년월일·성별은 개인정보 보호를 위해 싣지 않습니다. 본인 칸은 본인 카드에 입력한 값입니다.',
          style: TextStyle(fontSize: 11.5, color: Color(0xFF4A5263))),
    ];
  }

  List<Widget> _class() {
    final me = _selfRow(cert, selfId);
    final custom = '${cert['customTitle'] ?? ''}';
    final name = custom.isNotEmpty ? custom : '학급';
    final members = _members(cert);
    return [
      _head(),
      _title('학급 구성원 확인서', '헬스케어커넥트 상호 인증 기반'),
      _table(null, ['학급(모임)명', '신청인', '확인 인원', '발급일'], [
        [name, me.name, '${members.length}명', _dotDate(cert['issuedAt'] as String?)],
      ]),
      _table(null, ['번호', '역할', '성명', '상호 인증일'], [
        for (var i = 0; i < members.length; i++)
          [
            '${i + 1}',
            members[i]['relation'] == '본인' ? '신청인' : '${members[i]['relation'] ?? '구성원'}',
            members[i]['relation'] == '본인' ? me.name : '${members[i]['name'] ?? ''}',
            members[i]['relation'] == '본인' ? '—' : _dotDate(members[i]['confirmedAt'] as String?),
          ],
      ]),
      _statement('위 사람들은 「$name」의 구성원으로서 헬스케어커넥트에서 서로 관계를 수락하였음을 확인합니다.'),
      _foot('학급 확인'),
    ];
  }

  List<Widget> _club() {
    final me = _selfRow(cert, selfId);
    final custom = '${cert['customTitle'] ?? ''}';
    final club = custom.isNotEmpty ? custom : '동호회';
    final members = _members(cert);
    final image = imageFrom(cert['customImage'] as String?);
    final style = kindStyles['club']!;
    return [
      Container(
        decoration: BoxDecoration(borderRadius: BorderRadius.circular(12), border: Border.all(color: style.color.withValues(alpha: .4))),
        clipBehavior: Clip.antiAlias,
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Container(
            padding: const EdgeInsets.all(12),
            decoration: BoxDecoration(gradient: LinearGradient(colors: [style.color, style.deep])),
            child: Row(children: [
              const _Mark(),
              const SizedBox(width: 8),
              Expanded(child: Text(club, style: const TextStyle(color: Colors.white, fontWeight: FontWeight.w700, fontSize: 16))),
              const Text('MEMBER CARD', style: TextStyle(color: Colors.white70, fontSize: 11, letterSpacing: 1.2)),
            ]),
          ),
          Padding(
            padding: const EdgeInsets.all(14),
            child: Row(children: [
              Container(
                width: 72,
                height: 90,
                alignment: Alignment.center,
                decoration: BoxDecoration(color: style.color.withValues(alpha: .15), borderRadius: BorderRadius.circular(8)),
                clipBehavior: Clip.antiAlias,
                child: image != null
                    ? Image(image: image, fit: BoxFit.cover, width: 72, height: 90)
                    : Text(me.name.characters.length > 2 ? me.name.characters.skip(me.name.characters.length - 2).join() : me.name,
                        style: TextStyle(color: style.deep, fontWeight: FontWeight.w700, fontSize: 18)),
              ),
              const SizedBox(width: 14),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  _pair('성명', me.name),
                  _pair('회원번호', serialOf(cert)),
                  _pair('인증 회원', '${members.length}명'),
                  _pair('발급일', _dotDate(cert['issuedAt'] as String?)),
                ]),
              ),
            ]),
          ),
          Container(
            padding: const EdgeInsets.fromLTRB(14, 8, 8, 8),
            color: style.color.withValues(alpha: .08),
            child: Row(children: [
              const Expanded(child: Text('헬스케어커넥트 상호 인증 회원증 · 법적 효력 없음', style: TextStyle(fontSize: 11.5, color: Colors.black54))),
              CertQr(cert, size: 52),
            ]),
          ),
        ]),
      ),
      const SizedBox(height: 14),
      _table('회원 명부', ['번호', '성명', '관계', '상호 인증일'], [
        for (var i = 0; i < members.length; i++)
          [
            '${i + 1}',
            members[i]['relation'] == '본인' ? me.name : '${members[i]['name'] ?? ''}',
            members[i]['relation'] == '본인' ? '본인' : '${members[i]['relation'] ?? '회원'}',
            members[i]['relation'] == '본인' ? '—' : _dotDate(members[i]['confirmedAt'] as String?),
          ],
      ]),
    ];
  }

  Widget _pair(String label, String value) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 2),
        child: Row(children: [
          SizedBox(width: 64, child: Text(label, style: const TextStyle(fontSize: 12, color: Color(0xFF8A92A3)))),
          Expanded(child: Text(value, style: const TextStyle(fontWeight: FontWeight.w600))),
        ]),
      );
}

class _DarkMark extends StatelessWidget {
  const _DarkMark();

  @override
  Widget build(BuildContext context) => SizedBox(
        width: 22,
        height: 22,
        child: GridView.count(
          crossAxisCount: 2,
          mainAxisSpacing: 2,
          crossAxisSpacing: 2,
          physics: const NeverScrollableScrollPhysics(),
          children: List.generate(
            4,
            (index) => Container(decoration: BoxDecoration(color: index.isEven ? const Color(0xFF1D2230) : const Color(0xFF4C7FE8), borderRadius: BorderRadius.circular(2))),
          ),
        ),
      );
}

/// 한 장만 인쇄(인쇄 창 → PDF 저장 가능): 화면의 증명서를 그림으로 떠서 A4 한 장에 넣는다.
Future<void> printCertificate(GlobalKey boundaryKey, String name) async {
  final boundary = boundaryKey.currentContext?.findRenderObject() as RenderRepaintBoundary?;
  if (boundary == null) return;
  final image = await boundary.toImage(pixelRatio: 3);
  final bytes = await image.toByteData(format: ImageByteFormat.png);
  if (bytes == null) return;
  final document = pw.Document();
  document.addPage(pw.Page(
    pageFormat: PdfPageFormat.a4,
    margin: const pw.EdgeInsets.all(28),
    build: (_) => pw.Center(child: pw.Image(pw.MemoryImage(bytes.buffer.asUint8List()), fit: pw.BoxFit.contain)),
  ));
  await Printing.layoutPdf(name: name, onLayout: (_) async => document.save());
}

/// QR로 들어왔을 때(`/?verify=<id>`) 진위 확인 창. 진위·종류·발급일·인원 수만 보여 준다(이름 없음).
Future<void> showVerifyDialog(BuildContext context, String id) async {
  Map result = {'valid': false};
  try {
    final response = await http.get(Uri.parse('${AppConfig.baseUrl}/api/certificates/${Uri.encodeComponent(id)}/verify'));
    result = jsonDecode(utf8.decode(response.bodyBytes)) as Map;
  } catch (_) {
    result = {'valid': false, 'offline': true};
  }
  if (!context.mounted) return;
  final valid = result['valid'] == true;
  await showDialog<void>(
    context: context,
    builder: (context) => AlertDialog(
      icon: Icon(valid ? Icons.verified_outlined : Icons.error_outline, color: valid ? const Color(0xFF2BA57A) : const Color(0xFFE53935), size: 40),
      title: Text(valid
          ? '헬스케어커넥트가 발급한 증명서입니다'
          : result['offline'] == true
              ? '검증 서버에 연결하지 못했습니다'
              : '확인되지 않는 증명서입니다'),
      content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: valid
          ? [
              const Text('서로 수락한 관계로 발급된 확인서가 실제로 있습니다.'),
              const SizedBox(height: 12),
              Text('종류: ${_kindNames[result['kind']] ?? result['title'] ?? ''}'),
              Text('발행번호: ${result['serial'] ?? ''}'),
              Text('발급일: ${_longDate(result['issuedAt'] as String?)}'),
              Text('구성원: ${(result['memberCount'] as num?)?.toInt() ?? 0}명(이름은 표시하지 않음)'),
              Text('전자 서명: ${result['hasVc'] == true ? 'VC 서명 있음' : '없음'}'),
              const SizedBox(height: 12),
              const Text('법적 효력이 있는 공문서가 아니라 헬스케어커넥트 안의 관계 확인서입니다.', style: TextStyle(fontSize: 12.5)),
            ]
          : [Text(result['offline'] == true ? '잠시 후 다시 QR을 찍어 주세요.' : '삭제됐거나 헬스케어커넥트가 발급하지 않은 증명서입니다.')]),
      actions: [FilledButton(onPressed: () => Navigator.pop(context), child: const Text('닫기'))],
    ),
  );
}

/// 웹 시작 주소에 ?verify=가 있으면 한 번 검증 창을 연다.
String? get verifyIdFromUrl => kIsWeb ? Uri.base.queryParameters['verify'] : null;

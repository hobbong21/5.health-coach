import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:image_picker/image_picker.dart';
import 'package:mobile_scanner/mobile_scanner.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/id_ocr.dart';
import '../../core/images.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';
import '../shell/messenger_controller.dart';
import 'certificates.dart';

const _certLabels = {'family': '가족증', 'club': '동호회증', 'class': '학급증'};
const _idTypes = [('idcard', '주민등록증'), ('driver', '운전면허증'), ('passport', '여권'), ('other', '기타 신분증')];

/// 내 신분 카드 · 증명서(웹 mountMyId): 본인 카드 · 만들기 마법사 · QR 읽기 · 증명서 발급 · 발급한 증명서 · 상세.
class MyIdView extends StatefulWidget {
  const MyIdView({super.key});

  @override
  State<MyIdView> createState() => _MyIdViewState();
}

class _MyIdViewState extends State<MyIdView> {
  final scroll = ScrollController();
  final detailKey = GlobalKey();
  final printKey = GlobalKey();
  Map? selfId;
  List<Map> certificates = [];
  Map eligibility = {};
  bool loading = true;
  String? error;

  /// 마법사 단계: null | method | scan | form | qr
  String? wizard;
  String method = 'manual';
  String idType = 'other';
  Uint8List? photo;
  IdOcrResult? ocr;
  String scanStatus = '';
  OcrJob? recognition;
  final name = TextEditingController();
  final birth = TextEditingController();
  String gender = 'male';
  String? qrResult;

  String? issueKind;
  final certTitleInput = TextEditingController();
  String? certImage;
  String? openCertId;

  AppSession get session => context.read<AppSession>();

  @override
  void initState() {
    super.initState();
    render();
  }

  @override
  void dispose() {
    recognition?.cancel();
    for (final controller in [name, birth, certTitleInput]) {
      controller.dispose();
    }
    scroll.dispose();
    super.dispose();
  }

  Future<void> render() async {
    try {
      final api = session.api;
      final results = await Future.wait([api.get('/self-id'), api.get('/certificates'), api.get('/certificates/eligibility')]);
      if (!mounted) return;
      setState(() {
        selfId = (results[0] as Map)['selfId'] as Map?;
        certificates = (results[1] as List).cast<Map>();
        eligibility = results[2] as Map;
        loading = false;
        error = null;
        if (openCertId != null && !certificates.any((cert) => cert['id'] == openCertId)) openCertId = null;
      });
    } catch (cause) {
      if (mounted) {
        setState(() {
          loading = false;
          error = '$cause';
        });
      }
    }
  }

  void closeWizard() {
    recognition?.cancel();
    recognition = null;
    setState(() {
      wizard = null;
      photo = null;
      ocr = null;
      qrResult = null;
    });
  }

  void chooseMethod(String value) {
    method = value;
    idType = value == 'scan' ? 'idcard' : 'other';
    if (value == 'scan') {
      setState(() {
        wizard = 'scan';
        scanStatus = '신분증을 틀 안에 가득 맞추고 빛 반사 없이 찍어 주세요(여권은 사진면 아래 두 줄이 보이게). 사진과 주민번호 뒷자리는 이 기기에서만 쓰고 서버로 보내지 않습니다.';
      });
    } else {
      openForm();
    }
  }

  void openForm() {
    recognition?.cancel();
    recognition = null;
    name.text = ocr?.name ?? (name.text.isEmpty ? session.displayName : name.text);
    birth.text = ocr?.birth ?? birth.text;
    gender = ocr?.gender ?? gender;
    setState(() => wizard = 'form');
  }

  /// 찍은(고른) 사진을 화면에 두고 이 기기 안에서 글자를 읽는다. 사진은 이 화면의 메모리에만 둔다.
  Future<void> takePhoto(ImageSource source) async {
    final file = await ImagePicker().pickImage(source: source, maxWidth: 1600, maxHeight: 1600, imageQuality: 90);
    if (file == null || !mounted) return;
    final bytes = await file.readAsBytes();
    recognition?.cancel();
    setState(() {
      photo = bytes;
      ocr = null;
    });
    if (!IdOcr.available) {
      setState(() => scanStatus = "글자 인식을 쓸 수 없습니다. '확인하기'에서 직접 입력해 주세요.");
      return;
    }
    setState(() => scanStatus = '글자 인식 준비 중… 처음 한 번은 인식 데이터를 받느라 오래 걸릴 수 있습니다.');
    final job = IdOcr.recognize(bytes, idType, (progress) {
      if (mounted && recognition != null) setState(() => scanStatus = '글자 인식 중 ${(progress * 100).round()}%');
    });
    recognition = job;
    try {
      final result = await job.result;
      if (recognition != job || !mounted) return;
      recognition = null;
      final found = [if (result.name != null) '이름', if (result.birth != null) '생년월일', if (result.gender != null) '성별'];
      setState(() {
        ocr = result;
        scanStatus = found.isNotEmpty ? "${found.join('·')}을(를) 읽었습니다. '확인하기'를 눌러 값을 확인하세요." : "글자를 읽지 못했습니다. 다시 찍거나 '확인하기'에서 직접 입력하세요.";
      });
    } catch (cause) {
      if (recognition != job || !mounted) return;
      recognition = null;
      setState(() => scanStatus = '$cause'.contains('cancelled') ? '인식을 멈췄습니다.' : "글자 인식에 실패했습니다. 다시 찍거나 '확인하기'에서 직접 입력하세요.");
    }
  }

  Future<void> saveSelfId() async {
    final ok = await attempt(context, () => session.api.put('/self-id', {
          'name': name.text.trim(),
          'birth': birth.text.trim(),
          'gender': gender,
          'type': idType,
          'method': method,
        }));
    if (!ok || !mounted) return;
    closeWizard();
    toast(context, '본인 카드를 저장했습니다.');
    await render();
  }

  Future<void> issue() async {
    final kind = issueKind;
    if (kind == null) return;
    final cert = await guard(context, () => session.api.post('/certificates', {
          'kind': kind,
          'customTitle': certTitleInput.text.trim(),
          'customImage': ?certImage,
        }));
    if (cert is! Map || !mounted) return;
    toast(context, '${certTitle(cert)}을 발급했습니다.');
    setState(() {
      issueKind = null;
      certImage = null;
      certTitleInput.clear();
    });
    await render();
  }

  void openCert(String id) {
    setState(() => openCertId = id);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      final target = detailKey.currentContext;
      if (target != null) Scrollable.ensureVisible(target, duration: const Duration(milliseconds: 400), curve: Curves.easeOut);
    });
  }

  @override
  Widget build(BuildContext context) {
    if (loading) return const Center(child: CircularProgressIndicator());
    if (error != null) return EmptyHint(error!);
    final chats = context.read<MessengerController>();
    final cert = certificates.cast<Map?>().firstWhere((item) => item?['id'] == openCertId, orElse: () => null);
    return WorkspaceList(controller: scroll, children: [
      Section(title: '본인 카드', trailing: QuietButton('QR 코드 읽기', onPressed: () {
        // 웹은 기존 웹처럼 브라우저 내장 인식기(BarcodeDetector)만 쓴다(외부 CDN 스크립트는 CSP로 막힘).
        if (kIsWeb) MobileScannerPlatform.instance.setWebBarcodeReader(WebBarcodeReader.barcodeDetector);
        setState(() {
          wizard = 'qr';
          qrResult = null;
        });
      }), children: [
        if (selfId != null) ...[
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Avatar(name: '${selfId!['name']}', size: 64),
            const SizedBox(width: 16),
            Expanded(
              child: Wrap(spacing: 24, runSpacing: 8, children: [
                _fact('이름', '${selfId!['name']}'),
                _fact('생년월일', _dottedBirth('${selfId!['birth']}')),
                _fact('성별', selfId!['gender'] == 'male' ? '남성' : '여성'),
                _fact('입력 방법', selfId!['method'] == 'scan' ? '${_idTypes.firstWhere((type) => type.$1 == selfId!['type'], orElse: () => _idTypes.last).$2} 촬영 후 확인' : '직접 입력'),
              ]),
            ),
          ]),
          const SizedBox(height: 10),
          Text(
            '본인이 입력한 정보입니다(${selfId!['method'] == 'scan' ? '신분증 사진에서 읽은 뒤 본인이 확인' : '직접 입력'}). 기관 확인을 거친 신원 정보가 아닙니다. 등록일 ${longDate(selfId!['issuedAt'])}',
            style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText),
          ),
          FormFooter(actions: [
            QuietButton('삭제', danger: true, onPressed: () async {
              if (await attempt(context, () => session.api.delete('/self-id'))) await render();
            }),
            SaveButton('다시 만들기', onPressed: () => setState(() => wizard = 'method')),
          ]),
        ] else ...[
          Text('이름·생년월일·성별로 나를 소개하는 카드를 만듭니다. 신분증 사진은 서버로 보내지 않습니다.', style: TextStyle(color: context.gp.secondaryText)),
          FormFooter(actions: [SaveButton('본인 카드 만들기', onPressed: () => setState(() => wizard = 'method'))]),
        ],
      ]),
      if (wizard != null) _wizard(),
      Section(title: '증명서 발급', padding: false, children: [
        for (final entry in _certLabels.entries)
          Builder(builder: (context) {
            final rule = eligibility[entry.key] as Map? ?? const {};
            final eligible = rule['eligible'] == true;
            return ContactRow(
              name: entry.value,
              leading: LetterBox(entry.key == 'family' ? '가' : entry.key == 'club' ? '동' : '학', color: kindStyles[entry.key]?.color),
              subtitle: '상대가 수락한 구성원 ${rule['confirmed'] ?? 0}명 / 필요 ${rule['minimum'] ?? '-'}명',
              actions: [
                QuietButton(eligible ? '발급' : '구성원 부족', onPressed: eligible ? () => setState(() => issueKind = entry.key) : null),
              ],
            );
          }),
        if (issueKind != null)
          Padding(
            padding: const EdgeInsets.all(16),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              SubHeading('${_certLabels[issueKind]} 발급'),
              LabeledField(label: '증명서 이름 (선택)', controller: certTitleInput, maxLength: 40, hint: '예: 우리 가족'),
              if (certImage != null)
                Align(
                  alignment: Alignment.centerLeft,
                  child: ClipRRect(borderRadius: BorderRadius.circular(8), child: Image(image: imageFrom(certImage)!, height: 110)),
                ),
              FormFooter(actions: [
                QuietButton('대표 사진', icon: Icons.image_outlined, onPressed: () async {
                  final url = await guard(context, () => pickImageDataUrl(maxSide: 720));
                  if (url != null && mounted) setState(() => certImage = url);
                }),
                SaveButton('발급하기', onPressed: issue),
              ]),
            ]),
          ),
      ]),
      Section(title: '발급한 증명서', trailing: CountChip('${certificates.length}'), children: [
        if (certificates.isEmpty)
          const EmptyHint('아직 발급한 증명서가 없습니다.')
        else ...[
          LayoutBuilder(builder: (context, constraints) {
            final columns = (constraints.maxWidth / 300).floor().clamp(1, 3);
            final width = (constraints.maxWidth - (columns - 1) * 14) / columns;
            return Wrap(spacing: 14, runSpacing: 14, children: [
              for (final item in certificates)
                SizedBox(
                  width: width,
                  child: CertWalletCard(cert: item, selfId: selfId, open: item['id'] == openCertId, onTap: () => openCert('${item['id']}')),
                ),
            ]);
          }),
          const SizedBox(height: 10),
          Text('증명서를 누르면 문서와 인증한 구성원을 보고, 구성원 모두와 그룹 채팅을 열 수 있습니다. QR을 찍으면 누구나 진위만 확인할 수 있습니다(이름은 보이지 않음).',
              style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
        ],
      ]),
      if (cert != null)
        KeyedSubtree(
          key: detailKey,
          child: Section(
            title: '${certTitle(cert)} · 상세',
            trailing: QuietButton('닫기', onPressed: () => setState(() => openCertId = null)),
            children: [
              RepaintBoundary(key: printKey, child: CertDocument(cert: cert, selfId: selfId)),
              Builder(builder: (context) {
                final people = ((cert['members'] as List?) ?? const []).cast<Map>().where((member) => member['relation'] != '본인').toList();
                return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  SubHeading('인증한 구성원 ${people.length}명'),
                  for (final member in people)
                    ContactRow(
                      name: '${member['name'] ?? ''}',
                      subtitle: '${member['relation'] ?? '구성원'} · ${member['confirmedAt'] != null ? '${longDate(member['confirmedAt'])} 상호 인증' : '상호 인증'}',
                      actions: [QuietButton('1:1 대화', onPressed: () => guard(context, () => chats.openChatWith('${member['id']}')))],
                    ),
                  FormFooter(
                    note: cert['chatConversationId'] != null ? '이 증명서의 그룹 채팅이 있습니다. 누르면 이어서 대화합니다.' : '누르면 구성원 모두가 들어간 그룹 채팅을 만듭니다.',
                    actions: [
                      QuietButton('인쇄·PDF 저장', onPressed: () => guard(context, () => printCertificate(printKey, certTitle(cert)))),
                      ArmedButton(
                        label: '삭제',
                        armedLabel: '한 번 더 누르면 삭제',
                        onConfirmed: () async {
                          if (await attempt(context, () => session.api.delete('/certificates/${cert['id']}'))) {
                            openCertId = null;
                            await render();
                          }
                        },
                      ),
                      SaveButton('그룹 채팅 (${people.length + 1}명)', onPressed: () async {
                        final data = await guard(context, () => session.api.post('/certificates/${cert['id']}/chat'));
                        if (data is Map && data['conversation'] is Map) await chats.openConversation('${(data['conversation'] as Map)['id']}');
                      }),
                    ],
                  ),
                ]);
              }),
            ],
          ),
        ),
    ]);
  }

  Widget _fact(String label, String value) => SizedBox(
        width: 150,
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(label, style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
          Text(value, style: const TextStyle(fontWeight: FontWeight.w600)),
        ]),
      );

  static String _dottedBirth(String birth) => birth.length == 6 ? '${birth.substring(0, 2)}.${birth.substring(2, 4)}.${birth.substring(4, 6)}' : birth;

  Widget _wizard() {
    final close = QuietButton('닫기', onPressed: closeWizard);
    switch (wizard) {
      case 'method':
        return Section(title: '본인 카드 만들기 · 방법', trailing: close, padding: false, children: [
          ContactRow(
            name: '직접 입력',
            leading: const LetterBox('입'),
            subtitle: '이름·생년월일·성별을 바로 입력합니다',
            actions: const [Text('→')],
            onTap: () => chooseMethod('manual'),
          ),
          ContactRow(
            name: '신분증 촬영',
            leading: const LetterBox('촬'),
            subtitle: '신분증을 찍으면 이 기기 안에서 글자를 읽어 채웁니다',
            actions: const [Text('→')],
            onTap: () => chooseMethod('scan'),
          ),
        ]);
      case 'scan':
        return Section(title: '신분증 촬영', trailing: close, children: [
          LabeledSelect<String>(
            label: '신분증 종류',
            value: idType,
            items: _idTypes,
            onChanged: (value) => setState(() => idType = value),
          ),
          AspectRatio(
            aspectRatio: 1.586,
            child: Container(
              decoration: BoxDecoration(
                color: Colors.black,
                borderRadius: BorderRadius.circular(12),
                border: Border.all(color: Colors.white24, width: 2),
              ),
              clipBehavior: Clip.antiAlias,
              alignment: Alignment.center,
              child: photo != null
                  ? Image.memory(photo!, fit: BoxFit.contain)
                  : const Text('신분증을 틀 안에 맞춰 찍어 주세요', style: TextStyle(color: Colors.white70)),
            ),
          ),
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text(scanStatus, style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
          ),
          FormFooter(actions: [
            QuietButton('사진 선택', onPressed: () => guard(context, () => takePhoto(ImageSource.gallery))),
            QuietButton(photo == null ? '촬영' : '다시 찍기', onPressed: () => guard(context, () => takePhoto(ImageSource.camera))),
            SaveButton(photo == null ? '직접 입력' : '확인하기', onPressed: openForm),
          ]),
        ]);
      case 'qr':
        return Section(title: 'QR 코드 읽기', trailing: close, children: [
          if (qrResult == null)
            SizedBox(
              height: 300,
              child: ClipRRect(
                borderRadius: BorderRadius.circular(12),
                child: MobileScanner(
                  onDetect: (capture) {
                    final value = capture.barcodes.firstOrNull?.rawValue;
                    if (value != null && mounted) setState(() => qrResult = value);
                  },
                  errorBuilder: (context, error) => Center(
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Text(
                        error.errorCode == MobileScannerErrorCode.permissionDenied
                            ? '카메라 권한이 거부되었습니다.'
                            : '카메라를 열지 못했습니다. 보안 연결(https) 주소나 앱에서 열어 주세요.',
                        textAlign: TextAlign.center,
                      ),
                    ),
                  ),
                ),
              ),
            ),
          const SizedBox(height: 8),
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Icon(qrResult == null ? Icons.info_outline : Icons.check_circle_outline, size: 18, color: context.gp.secondaryText),
            const SizedBox(width: 6),
            Expanded(
              child: qrResult == null
                  ? Text('QR 코드를 화면 가운데에 맞춰 주세요.', style: TextStyle(color: context.gp.secondaryText))
                  : SelectableText.rich(TextSpan(children: [
                      const TextSpan(text: '인식한 내용: '),
                      TextSpan(text: qrResult, style: const TextStyle(fontWeight: FontWeight.w600)),
                    ])),
            ),
          ]),
          if (qrResult != null && Uri.tryParse(qrResult!)?.queryParameters['verify'] != null)
            Padding(
              padding: const EdgeInsets.only(top: 8),
              child: Align(
                alignment: Alignment.centerRight,
                child: SaveButton('진위 확인', onPressed: () => showVerifyDialog(context, Uri.parse(qrResult!).queryParameters['verify']!)),
              ),
            ),
        ]);
      default:
        final missing = ocr == null
            ? const <String>[]
            : [if (ocr!.name == null) '이름', if (ocr!.birth == null) '생년월일', if (ocr!.gender == null) '성별'];
        return Section(title: ocr != null ? '본인 카드 만들기 · 인식 결과 확인' : '본인 카드 만들기 · 정보 입력', trailing: close, children: [
          if (photo != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: ClipRRect(borderRadius: BorderRadius.circular(10), child: Image.memory(photo!, height: 160, fit: BoxFit.contain)),
            ),
          if (ocr != null)
            Padding(
              padding: const EdgeInsets.only(bottom: 10),
              child: Text('사진에서 읽은 값입니다. 신분증과 같은지 확인하고 틀린 곳은 고쳐 주세요.${missing.isNotEmpty ? ' 읽지 못한 항목: ${missing.join(', ')}' : ''}',
                  style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
            ),
          LabeledField(label: '이름', controller: name, maxLength: 32),
          LabeledField(label: '생년월일 6자리 (예: 900315)', controller: birth, maxLength: 6, keyboardType: TextInputType.number),
          LabeledSelect<String>(
            label: '성별',
            value: gender,
            items: const [('male', '남성'), ('female', '여성')],
            onChanged: (value) => setState(() => gender = value),
          ),
          FormFooter(
            note: ocr != null ? '확인한 값이 본인이 입력한 정보로 저장됩니다.' : '본인이 입력한 정보로 표시됩니다.',
            actions: [SaveButton('저장', onPressed: saveSelfId)],
          ),
        ]);
    }
  }
}

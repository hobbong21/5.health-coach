import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/config.dart';
import '../../core/format.dart';
import '../../core/images.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../legal/legal_screens.dart';
import '../../widgets/kit.dart';
import '../shell/messenger_controller.dart';

const _sections = <(String, String, IconData)>[
  ('profile', '프로필', Icons.account_circle_outlined),
  ('notifications', '알림', Icons.notifications_none),
  ('privacy', '개인정보', Icons.visibility_outlined),
  ('appearance', '화면', Icons.contrast),
  ('security', '보안', Icons.shield_outlined),
  ('storage', '데이터', Icons.storage_outlined),
  ('legal', '약관 및 정책', Icons.gavel_outlined),
];

/// 설정(웹 settings 화면): 왼쪽 분류(프로필·알림·개인정보·화면·보안·데이터) + 오른쪽 내용.
class SettingsView extends StatelessWidget {
  const SettingsView({super.key});

  @override
  Widget build(BuildContext context) {
    final chats = context.watch<MessengerController>();
    final session = context.watch<AppSession>();
    final nav = Card(
      clipBehavior: Clip.antiAlias,
      child: Column(children: [
        for (final (key, label, icon) in _sections)
          ListTile(
            selected: chats.settingsSection == key,
            selectedTileColor: context.cs.primary.withValues(alpha: .08),
            leading: Icon(icon),
            title: Text(label),
            trailing: const Text('→'),
            onTap: () => chats.setSettingsSection(key),
          ),
        // 하부 메뉴: ☰ 메뉴에서 옮겨 온 고객센터 · 야간 모드 · 로그아웃.
        const Divider(height: 1),
        ListTile(
          leading: const Icon(Icons.support_agent_outlined),
          title: const Text('고객센터'),
          trailing: const Text('→'),
          onTap: () => chats.setView('support'),
        ),
        SwitchListTile(
          secondary: Icon(session.themeMode == ThemeMode.dark ? Icons.dark_mode : Icons.dark_mode_outlined),
          title: const Text('야간 모드'),
          value: session.themeMode == ThemeMode.dark,
          onChanged: (_) => session.toggleTheme(),
        ),
        ListTile(
          leading: Icon(Icons.logout, color: context.gp.danger),
          title: Text('로그아웃', style: TextStyle(color: context.gp.danger)),
          onTap: () => session.logout(),
        ),
      ]),
    );
    final content = switch (chats.settingsSection) {
      'notifications' => const _Notifications(),
      'privacy' => const _Privacy(),
      'appearance' => const _Appearance(),
      'security' => const _Security(),
      'storage' => const _Storage(),
      'legal' => const LegalHub(),
      _ => const _Profile(),
    };
    return LayoutBuilder(builder: (context, constraints) {
      if (constraints.maxWidth > 760) {
        return ListView(padding: const EdgeInsets.fromLTRB(16, 16, 16, 32), children: [
          ContentWidth(
            maxWidth: 1000,
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              SizedBox(width: 220, child: nav),
              const SizedBox(width: 12),
              Expanded(child: content),
            ]),
          ),
        ]);
      }
      return ListView(padding: const EdgeInsets.fromLTRB(12, 12, 12, 32), children: [nav, const SizedBox(height: 12), content]);
    });
  }
}

class _SectionHeader extends StatelessWidget {
  const _SectionHeader(this.kicker, this.title, this.description);
  final String kicker;
  final String title;
  final String description;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(4, 4, 4, 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text(kicker, style: TextStyle(fontSize: 11, letterSpacing: .8, fontWeight: FontWeight.w600, color: context.cs.primary)),
          Text(title, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600)),
          const SizedBox(height: 2),
          Text(description, style: TextStyle(color: context.gp.secondaryText)),
        ]),
      );
}

class _Switch extends StatelessWidget {
  const _Switch(this.setting, this.title, this.subtitle);
  final String setting;
  final String title;
  final String subtitle;

  @override
  Widget build(BuildContext context) {
    final session = context.watch<AppSession>();
    return SwitchListTile(
      title: Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
      subtitle: Text(subtitle),
      value: session.flag(setting),
      onChanged: (value) {
        session.setSetting(setting, value);
        toast(context, '설정을 저장했습니다.');
      },
    );
  }
}

class _Note extends StatelessWidget {
  const _Note(this.text);
  final String text;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(top: 10),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(Icons.info_outline, size: 16, color: context.gp.secondaryText),
          const SizedBox(width: 6),
          Expanded(child: Text(text, style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText))),
        ]),
      );
}

class _Profile extends StatefulWidget {
  const _Profile();

  @override
  State<_Profile> createState() => _ProfileState();
}

class _ProfileState extends State<_Profile> {
  late final AppSession session = context.read<AppSession>();
  late final name = TextEditingController(text: session.displayName);
  late final bio = TextEditingController(text: '${session.settings['bio'] ?? ''}');

  @override
  void dispose() {
    name.dispose();
    bio.dispose();
    super.dispose();
  }

  Future<void> photo() async {
    final url = await guard(context, () => pickImageDataUrl(maxSide: 320));
    if (url == null || !mounted) return;
    final user = await guard(context, () => session.api.patch('/users/me', {'avatar': url}));
    if (user is Map && mounted) {
      session.setUser({...session.user, ...user});
      toast(context, '프로필 사진을 저장했습니다.');
    }
  }

  Future<void> save() async {
    final displayName = name.text.trim();
    final result = await guard(context, () => session.api.patch('/auth/profile', {'displayName': displayName.length > 32 ? displayName.substring(0, 32) : displayName}));
    if (result is! Map || !mounted) return;
    if (result['user'] is Map) session.setUser(result['user'] as Map);
    final text = bio.text.trim();
    await session.setSetting('bio', text.length > 100 ? text.substring(0, 100) : text);
    if (mounted) toast(context, '프로필 설정을 저장했습니다.');
  }

  @override
  Widget build(BuildContext context) {
    final session = context.watch<AppSession>();
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const _SectionHeader('YOUR IDENTITY', '프로필', '계정 표시 이름은 서버에, 소개 문구는 브라우저에 저장합니다.'),
      Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              Avatar(name: session.displayName, url: session.user['avatar'] as String?, size: 64),
              const SizedBox(width: 14),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(session.displayName, style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600)),
                  Text('${session.user['email'] ?? '로그인 필요'}', style: TextStyle(color: context.gp.secondaryText)),
                ]),
              ),
              QuietButton('사진 변경', onPressed: photo),
            ]),
            const SizedBox(height: 16),
            LabeledField(label: '표시 이름', controller: name, maxLength: 32),
            LabeledField(label: '소개', controller: bio, maxLength: 100, maxLines: 3),
            FormFooter(note: '이름은 계정 데이터베이스, 소개는 이 브라우저에 저장됩니다.', actions: [SaveButton('변경 저장 →', onPressed: save)]),
          ]),
        ),
      ),
    ]);
  }
}

class _Notifications extends StatelessWidget {
  const _Notifications();

  @override
  Widget build(BuildContext context) => const Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        _SectionHeader('PREFERENCES', '알림', '샘플 인터페이스에 표시할 알림 기본값을 설정합니다. 실제 알림은 전송되지 않습니다.'),
        Card(
          child: Column(children: [
            _Switch('notifyMessages', '개인 대화', '샘플 개인 대화의 알림 표시'),
            _Switch('notifyGroups', '그룹 대화', '그룹 대화의 알림 표시'),
            _Switch('notifySound', '알림 소리', '미리보기용 소리 설정 상태'),
          ]),
        ),
        _Note('브라우저 알림 권한을 요청하거나 소리를 재생하지 않습니다.'),
      ]);
}

class _Privacy extends StatelessWidget {
  const _Privacy();

  @override
  Widget build(BuildContext context) {
    final session = context.watch<AppSession>();
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const _SectionHeader('VISIBILITY', '개인정보', '샘플 프로필의 가시성 표시를 설정합니다. 실제 계정 상태에는 영향을 주지 않습니다.'),
      Card(
        child: Column(children: [
          const _Switch('showOnline', '온라인 표시', '프로필에 활동 중 상태 표시'),
          const _Switch('readReceipts', '읽음 표시', '내 메시지 옆 확인 표시'),
          ListTile(
            title: const Text('마지막 활동', style: TextStyle(fontWeight: FontWeight.w600)),
            subtitle: const Text('샘플 프로필에 사용할 표시 범위'),
            trailing: DropdownButton<String>(
              value: session.settings['lastSeen'] == 'nobody' ? 'nobody' : 'everyone',
              underline: const SizedBox.shrink(),
              items: const [
                DropdownMenuItem(value: 'everyone', child: Text('모든 사람')),
                DropdownMenuItem(value: 'nobody', child: Text('표시 안 함')),
              ],
              onChanged: (value) {
                session.setSetting('lastSeen', value);
                toast(context, '설정을 저장했습니다.');
              },
            ),
          ),
        ]),
      ),
      const _Note('이 화면은 네트워크 요청이나 실제 개인정보 변경을 수행하지 않습니다.'),
    ]);
  }
}

class _Appearance extends StatelessWidget {
  const _Appearance();

  @override
  Widget build(BuildContext context) {
    final session = context.watch<AppSession>();
    final dark = session.themeMode == ThemeMode.dark;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const _SectionHeader('YOUR WORKSPACE', '화면', '색상과 목록 밀도를 조정합니다. 테마 선택은 로컬에 보존됩니다.'),
      Card(
        child: Column(children: [
          ListTile(
            title: const Text('강조 색상', style: TextStyle(fontWeight: FontWeight.w600)),
            subtitle: const Text('선택 상태와 주요 동작에 사용'),
            trailing: Wrap(spacing: 8, children: [
              for (final entry in accents.entries)
                Tooltip(
                  message: '${entry.value.$1} 강조색',
                  child: InkWell(
                    customBorder: const CircleBorder(),
                    onTap: () => session.setAccent(entry.key),
                    child: Container(
                      width: 28,
                      height: 28,
                      decoration: BoxDecoration(
                        color: entry.value.$2,
                        shape: BoxShape.circle,
                        border: Border.all(color: session.accent == entry.key ? context.cs.onSurface : Colors.transparent, width: 2.5),
                      ),
                    ),
                  ),
                ),
            ]),
          ),
          const _Switch('compactList', '촘촘한 대화 목록', '대화 행 간격을 줄여 한 번에 더 많이 보기'),
          ListTile(
            title: const Text('색상 모드', style: TextStyle(fontWeight: FontWeight.w600)),
            subtitle: const Text('현재 브라우저에 저장된 테마'),
            trailing: OutlinedButton(onPressed: session.toggleTheme, child: Text(dark ? '라이트 모드' : '다크 모드')),
          ),
        ]),
      ),
      if (dark) const _Note('다크 모드는 기존 웹과 같이 보라색 강조를 씁니다.'),
    ]);
  }
}

class _Storage extends StatelessWidget {
  const _Storage();

  @override
  Widget build(BuildContext context) {
    final session = context.watch<AppSession>();
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const _SectionHeader('SERVER + BROWSER', '데이터와 저장', '메시지·계정은 이 서버의 데이터베이스 파일에 저장됩니다.'),
      Card(
        child: ListTile(
          leading: const Icon(Icons.storage_outlined),
          title: const Text('서버 데이터베이스', style: TextStyle(fontWeight: FontWeight.w600)),
          subtitle: const Text('사용자, 세션, 대화, 메시지 영구 저장'),
          trailing: const CountChip('서버측'),
        ),
      ),
      const SizedBox(height: 10),
      Card(
        child: Padding(
          padding: const EdgeInsets.all(16),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              const Text('브라우저 표시 설정'),
              const Spacer(),
              Text('${session.settingsBytes} 바이트', style: const TextStyle(fontWeight: FontWeight.w600)),
            ]),
            const SizedBox(height: 8),
            ClipRRect(borderRadius: BorderRadius.circular(6), child: const LinearProgressIndicator(value: .12, minHeight: 8)),
            const SizedBox(height: 6),
            Text('테마/알림 표시 기본값과 소개 문구는 현재 브라우저에 보관됩니다.', style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
          ]),
        ),
      ),
      const SizedBox(height: 10),
      Card(
        child: ListTile(
          leading: const Icon(Icons.download_outlined),
          title: const Text('내 데이터 내려받기', style: TextStyle(fontWeight: FontWeight.w600)),
          subtitle: const Text('건강정보 · 기록 · 대화 등 내 기록 전체를 JSON 파일로 받습니다(비밀번호 같은 비밀 값은 빠집니다).'),
          trailing: const Icon(Icons.chevron_right),
          onTap: () => _exportMyData(context),
        ),
      ),
      const _Note('계정 이메일 검증과 비밀번호 재설정 메일은 메일 공급자를 설정한 뒤 활성화해야 합니다.'),
      const SizedBox(height: 14),
      OutlinedButton(
        style: OutlinedButton.styleFrom(foregroundColor: context.gp.danger, side: BorderSide(color: context.gp.danger), minimumSize: const Size.fromHeight(46)),
        onPressed: () async {
          await session.resetSettings();
          if (context.mounted) toast(context, '기본 설정으로 되돌렸습니다.');
        },
        child: const Text('브라우저 표시 설정 초기화'),
      ),
    ]);
  }
}

/// 보안(웹 mountSecurity + services.js 보강): 신뢰 점수 · 가입 방식(휴대폰·카카오 연결) · 로그인한 기기 ·
/// 계정 요약 · 간편번호 · 모든 기기 로그아웃 · 계정 삭제.
class _Security extends StatefulWidget {
  const _Security();

  @override
  State<_Security> createState() => _SecurityState();
}

class _SecurityState extends State<_Security> {
  final loader = GlobalKey<LoaderState>();
  final phone = TextEditingController();
  final otp = TextEditingController();
  final pin = TextEditingController();
  final pinConfirm = TextEditingController();

  AppSession get session => context.read<AppSession>();

  @override
  void dispose() {
    for (final controller in [phone, otp, pin, pinConfirm]) {
      controller.dispose();
    }
    super.dispose();
  }

  String get _redirectUri => '${AppConfig.baseUrl}/login.html';

  Future<(Map, Map, List<Map>, Map)> load() async {
    final api = session.api;
    final results = await Future.wait([
      api.get('/users/me'),
      api.get('/trust/me'),
      api.get('/auth/sessions'),
      api.get('/auth/kakao/url?redirectUri=${Uri.encodeQueryComponent(_redirectUri)}').catchError((_) => {'configured': false}),
    ]);
    return (results[0] as Map, results[1] as Map, ((results[2] as Map)['sessions'] as List).cast<Map>(), results[3] as Map);
  }

  Future<void> phoneCode() async {
    final result = await guard(context, () => session.api.post('/auth/otp/request', {'channel': 'sms', 'target': phone.text.trim(), 'purpose': 'link_phone'}));
    if (result is Map && mounted) {
      toast(context, result['demoCode'] != null ? '인증번호: ${result['demoCode']} (발송 공급자 미연결)' : '인증번호를 보냈습니다.');
    }
  }

  Future<void> linkPhone() async {
    if (await attempt(context, () => session.api.post('/auth/phone/link', {'phone': phone.text.trim(), 'otp': otp.text.trim()})) && mounted) {
      toast(context, '휴대폰을 연결했습니다.');
      loader.currentState?.reload();
    }
  }

  Future<void> kakaoLink() async {
    final result = await guard(context, () => session.api.get('/auth/kakao/url?redirectUri=${Uri.encodeQueryComponent(_redirectUri)}'));
    if (result is Map && result['url'] != null) await launchUrl(Uri.parse('${result['url']}'), webOnlyWindowName: kIsWeb ? '_self' : null);
  }

  Future<void> savePin() async {
    if (pin.text != pinConfirm.text) {
      toast(context, '두 번 입력한 간편번호가 다릅니다.');
      return;
    }
    if (await attempt(context, () => session.api.post('/auth/pin/setup', {'deviceId': session.deviceId, 'pin': pin.text})) && mounted) {
      pin.clear();
      pinConfirm.clear();
      toast(context, '간편번호를 저장했습니다. 로그인 화면에서 간편번호로 로그인할 수 있습니다.');
    }
  }

  @override
  Widget build(BuildContext context) {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const _SectionHeader('ACCOUNT SECURITY', '보안', '간편번호, 로그인한 기기와 계정 상태를 관리합니다.'),
      SizedBox(
        // Loader는 자체 스크롤이 있어 바깥 목록 안에서는 내용 높이만큼만 그린다.
        child: Loader<(Map, Map, List<Map>, Map)>(
          shrink: true,
          key: loader,
          load: load,
          builder: (context, data, _) {
            final (me, trust, sessions, kakao) = data;
            final provider = {'local': '휴대폰·이메일', 'kakao': '카카오', 'google': '구글'}[me['provider']] ?? '${me['provider'] ?? ''}';
            final phoneText = '${me['phone'] ?? ''}';
            final masked = phoneText.isEmpty
                ? '등록 안 됨'
                : phoneText.replaceAllMapped(RegExp(r'^(\+82)(\d{2})\d+(\d{4})$'), (match) => '${match[1]} ${match[2]}-****-${match[3]}');
            return ListView(shrinkWrap: true, physics: const NeverScrollableScrollPhysics(), padding: EdgeInsets.zero, children: [
              _card('신뢰 점수', [
                FactRow('신뢰 점수', '${trust['trustScore']}점'),
                FactRow('기본 점수', '${trust['baseline']}점'),
                FactRow('관계망 평판', '${trust['networkReputation']}'),
                FactRow('나를 인증한 사람', '${trust['endorserCount']}명'),
                const _Note('기본 점수(휴대폰 인증·증명서)와 나를 인증한 관계(가족·학급·친구, 오래될수록 약해짐)를 합쳐 계산합니다.'),
              ]),
              _card('가입 방식', [
                FactRow('가입', provider),
                FactRow('휴대폰 인증', me['phoneVerified'] == true ? '완료' : '안 됨'),
                if (me['phoneVerified'] != true) ...[
                  const SizedBox(height: 8),
                  LabeledField(label: '휴대폰 번호', controller: phone, keyboardType: TextInputType.phone, maxLength: 20),
                  Align(alignment: Alignment.centerRight, child: QuietButton('인증번호 받기', onPressed: phoneCode)),
                  LabeledField(label: '문자 인증번호 6자리', controller: otp, keyboardType: TextInputType.number, maxLength: 6),
                  FormFooter(note: '휴대폰을 연결하면 연락처로 나를 찾을 수 있고 신뢰 점수가 올라갑니다.', actions: [SaveButton('휴대폰 연결', onPressed: linkPhone)]),
                ],
                if (kakao['configured'] == true) ...[
                  const SizedBox(height: 8),
                  OutlinedButton(onPressed: kakaoLink, child: const Text('카카오 계정 연결 (친구 불러오기용) →')),
                ],
              ]),
              _card('로그인한 기기', [
                if (sessions.isEmpty) const EmptyHint('앱·API로 로그인한 기기가 없습니다.'),
                for (final item in sessions)
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text('${item['deviceId'] ?? '기기 정보 없음'}${item['current'] == true ? ' · 지금 이 기기' : ''}',
                        style: const TextStyle(fontWeight: FontWeight.w500)),
                    subtitle: Text('로그인 ${dateTimeShort(item['createdAt'])}${item['lastUsedAt'] != null ? ' · 최근 사용 ${dateTimeShort(item['lastUsedAt'])}' : ''}'),
                    trailing: item['current'] == true
                        ? null
                        : QuietButton('로그아웃', danger: true, onPressed: () async {
                            if (await attempt(context, () => session.api.post('/auth/sessions/revoke', {'id': item['id']})) && context.mounted) {
                              toast(context, '그 기기를 로그아웃했습니다.');
                              loader.currentState?.reload();
                            }
                          }),
                  ),
              ], trailing: CountChip('${sessions.length}')),
              _card(null, [
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: const Icon(Icons.shield_outlined),
                  title: Text('${me['email'] ?? session.user['email'] ?? ''}', style: const TextStyle(fontWeight: FontWeight.w600)),
                  subtitle: Text('휴대폰 $masked · 가입 ${longDate(me['createdAt'])}'),
                  trailing: const CountChip('서버측'),
                ),
                const SizedBox(height: 8),
                LabeledField(label: '간편번호 6자리', controller: pin, obscure: true, keyboardType: TextInputType.number, maxLength: 6),
                LabeledField(label: '한 번 더 입력', controller: pinConfirm, obscure: true, keyboardType: TextInputType.number, maxLength: 6),
                FormFooter(
                  note: '이 브라우저에서만 쓰는 번호입니다. 5번 틀리면 10분 동안 잠깁니다. 111111·123456 같은 번호는 쓸 수 없습니다.',
                  actions: [SaveButton('간편번호 저장', onPressed: savePin)],
                ),
              ]),
              Padding(
                padding: const EdgeInsets.only(top: 12),
                child: OutlinedButton(
                  style: OutlinedButton.styleFrom(minimumSize: const Size.fromHeight(46)),
                  onPressed: () => session.logout(all: true),
                  child: const Text('모든 기기에서 로그아웃 →'),
                ),
              ),
              Padding(
                padding: const EdgeInsets.only(top: 10),
                child: OutlinedButton(
                  style: OutlinedButton.styleFrom(
                    foregroundColor: context.gp.danger,
                    side: BorderSide(color: context.gp.danger),
                    minimumSize: const Size.fromHeight(46),
                  ),
                  onPressed: () async {
                    final done = await showDialog<bool>(
                      context: context,
                      builder: (_) => _DeleteAccountDialog(needsPassword: (me['provider'] ?? 'local') == 'local'),
                    );
                    if (done == true && context.mounted) {
                      toast(context, '탈퇴가 끝났습니다. 그동안 이용해 주셔서 감사합니다.');
                      await session.logout();
                    }
                  },
                  child: const Text('회원 탈퇴'),
                ),
              ),
            ]);
          },
        ),
      ),
    ]);
  }

  Widget _card(String? title, List<Widget> children, {Widget? trailing}) => Padding(
        padding: const EdgeInsets.only(bottom: 10),
        child: Card(
          child: Padding(
            padding: const EdgeInsets.all(16),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              if (title != null)
                Padding(
                  padding: const EdgeInsets.only(bottom: 8),
                  child: Row(children: [
                    Expanded(child: Text(title, style: TextStyle(fontWeight: FontWeight.w600, color: context.cs.primary))),
                    ?trailing,
                  ]),
                ),
              ...children,
            ]),
          ),
        ),
      );
}


/// 내 데이터 내려받기(GET /account/export → JSON 파일 저장)
Future<void> _exportMyData(BuildContext context) async {
  final api = context.read<AppSession>().api;
  Map? data;
  if (!await attempt(context, () async => data = await api.get('/account/export') as Map)) return;
  final bytes = Uint8List.fromList(utf8.encode(const JsonEncoder.withIndent('  ').convert(data)));
  final day = DateTime.now().toIso8601String().substring(0, 10);
  try {
    final saved = await FilePicker.saveFile(fileName: 'healthcare-connect-my-data-$day.json', bytes: bytes, mimeType: 'application/json');
    if (saved != null && context.mounted) toast(context, '내 데이터를 저장했습니다.');
  } catch (error) {
    if (context.mounted) toast(context, '파일을 저장하지 못했습니다: $error');
  }
}

/// 회원 탈퇴: 지워지는 것 · 남는 것을 알리고, 확인 문구(+ 일반 가입은 비밀번호)를 받는다.
class _DeleteAccountDialog extends StatefulWidget {
  const _DeleteAccountDialog({required this.needsPassword});
  final bool needsPassword;

  @override
  State<_DeleteAccountDialog> createState() => _DeleteAccountDialogState();
}

class _DeleteAccountDialogState extends State<_DeleteAccountDialog> {
  static const phrase = '탈퇴합니다';
  final confirmText = TextEditingController();
  final password = TextEditingController();
  bool busy = false;

  @override
  void dispose() {
    confirmText.dispose();
    password.dispose();
    super.dispose();
  }

  bool get ready => confirmText.text.trim() == phrase && (!widget.needsPassword || password.text.isNotEmpty);

  Future<void> submit() async {
    setState(() => busy = true);
    final api = context.read<AppSession>().api;
    final ok = await attempt(context, () => api.post('/account/delete', {
          'confirm': confirmText.text.trim(),
          if (widget.needsPassword) 'password': password.text,
        }));
    if (!mounted) return;
    setState(() => busy = false);
    if (ok) Navigator.pop(context, true);
  }

  @override
  Widget build(BuildContext context) {
    final muted = TextStyle(fontSize: 13, color: context.gp.secondaryText, height: 1.45);
    return AlertDialog(
      title: const Text('회원 탈퇴'),
      content: SizedBox(
        width: 420,
        child: SingleChildScrollView(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            const Text('탈퇴하면 바로 지워집니다', style: TextStyle(fontWeight: FontWeight.w700)),
            const SizedBox(height: 4),
            Text('건강정보 · 바이탈 · 일지 · 복약 · 검진 · 유전체 기록과 올린 파일, 관계 · 가족 공유 · 안심 케어 연결, '
                '닥터 대화, 동의 기록. 다른 사람과 나눈 대화의 내 메시지는 내용이 지워지고 \'탈퇴한 사용자\'로 남습니다.', style: muted),
            const SizedBox(height: 10),
            const Text('법령에 따라 남는 것', style: TextStyle(fontWeight: FontWeight.w700)),
            const SizedBox(height: 4),
            Text('결제 기록(주문명 · 금액 · 결제 번호)은 전자상거래법에 따라 결제일부터 5년 보관 뒤 자동 삭제합니다. '
                '서버 백업본에는 최대 14일 동안 남았다가 지워집니다.', style: muted),
            const SizedBox(height: 10),
            Text('필요하면 먼저 설정 › 데이터 › \'내 데이터 내려받기\'로 기록을 받아 두세요. 탈퇴는 되돌릴 수 없습니다.', style: muted),
            const SizedBox(height: 14),
            TextField(
              controller: confirmText,
              onChanged: (_) => setState(() {}),
              decoration: const InputDecoration(labelText: '확인 문구', hintText: phrase, helperText: '\'$phrase\'라고 입력하세요'),
            ),
            if (widget.needsPassword) ...[
              const SizedBox(height: 10),
              TextField(
                controller: password,
                obscureText: true,
                onChanged: (_) => setState(() {}),
                decoration: const InputDecoration(labelText: '비밀번호'),
              ),
            ],
          ]),
        ),
      ),
      actions: [
        TextButton(onPressed: busy ? null : () => Navigator.pop(context, false), child: const Text('취소')),
        FilledButton(
          style: FilledButton.styleFrom(backgroundColor: context.gp.danger),
          onPressed: ready && !busy ? submit : null,
          child: Text(busy ? '처리 중…' : '탈퇴하기'),
        ),
      ],
    );
  }
}

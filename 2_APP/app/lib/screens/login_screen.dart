import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';
import 'package:url_launcher/url_launcher.dart';

import '../core/api.dart';
import '../core/brand.dart';
import '../core/config.dart';
import '../core/session.dart';
import '../core/theme.dart';
import '../widgets/common.dart';
import 'legal/legal_screens.dart';

// TODO(임시): 테스트용 데모 계정 안내. 로그인 화면을 다시 정리할 때 이 상수와 _demoAccountBox를 지운다.
// 값은 backend/scripts/seed-demo.mjs 의 DEMO_ACCOUNT 와 같다.
const _demoId = 'demo@gpass.test';
const _demoPassword = 'gpass-demo-1234';

/// 로그인 화면 모드(웹 AUTH_MODES와 같음): 모드마다 보일 입력칸과 순서, 필수 여부.
/// identifier = 이메일 또는 휴대폰 번호(이메일 칸을 함께 쓴다).
class _AuthMode {
  const _AuthMode({
    required this.fields,
    required this.submit,
    required this.title,
    required this.subtitle,
    this.code,
    this.password,
    this.email,
  });
  final List<String> fields;
  final String submit;
  final String title;
  final String subtitle;
  final String? code;
  final String? password;
  final String? email;
}

const _modes = {
  'login': _AuthMode(
    fields: ['identifier', 'password'], submit: '로그인', title: '다시 만나서 반가워요.',
    subtitle: '이메일이나 휴대폰 번호로 로그인하거나 계정을 만드세요.', password: '비밀번호',
  ),
  'register': _AuthMode(
    fields: ['name', 'phone', 'otp', 'email', 'password'], code: 'phone', submit: '계정 만들기', title: '새 계정을 만들어 보세요.',
    subtitle: '휴대폰 문자 인증 후 비밀번호로 가입합니다. 이메일은 선택입니다.', password: '비밀번호 (영문+숫자 8자 이상)', email: '이메일 (선택)',
  ),
  'otp': _AuthMode(
    fields: ['identifier', 'otp'], code: 'identifier', submit: '인증번호로 로그인', title: '인증번호로 로그인하세요.',
    subtitle: '가입한 이메일이나 휴대폰 번호로 받은 6자리 인증번호를 입력하세요.',
  ),
  'pin': _AuthMode(fields: ['pin'], submit: '간편번호로 로그인', title: '간편번호로 로그인하세요.', subtitle: '이 기기에 등록한 6자리 간편번호를 입력하세요.'),
  'reset': _AuthMode(
    fields: ['email', 'otp', 'password'], code: 'email', submit: '비밀번호 변경', title: '비밀번호를 다시 설정해요.',
    subtitle: '가입한 이메일로 받은 인증번호를 확인한 뒤 새 비밀번호를 정합니다.', password: '새 비밀번호 (영문+숫자 8자 이상)', email: '가입한 이메일',
  ),
};

const _modeTabs = [
  ('login', '이미 계정이 있어요 · 로그인'),
  ('register', '새 계정 만들기'),
  ('otp', '인증번호로 로그인'),
  ('pin', '간편번호로 로그인'),
  ('reset', '비밀번호를 잊으셨나요?'),
];

class LoginScreen extends StatefulWidget {
  const LoginScreen({super.key});

  @override
  State<LoginScreen> createState() => _LoginScreenState();
}

class _LoginScreenState extends State<LoginScreen> {
  String mode = 'login';
  bool busy = false;
  Map<String, bool> consents = {};
  bool codeWait = false;
  String? error;
  final controllers = {for (final key in ['name', 'email', 'otp', 'phone', 'password', 'pin']) key: TextEditingController()};
  final otpFocus = FocusNode();

  /// 카카오·구글: 운영 키가 있으면 인가 주소, 키가 없는 개발 서버(localhost)면 데모 로그인.
  final social = <String, Map>{};

  _AuthMode get config => _modes[mode]!;
  TextEditingController field(String key) => controllers[key == 'identifier' ? 'email' : key]!;

  static bool get _localHost => ['localhost', '127.0.0.1', '10.0.2.2'].contains(Uri.parse(AppConfig.baseUrl).host);

  @override
  void initState() {
    super.initState();
    _loadSocial();
  }

  @override
  void dispose() {
    for (final controller in controllers.values) {
      controller.dispose();
    }
    otpFocus.dispose();
    super.dispose();
  }

  Future<void> _loadSocial() async {
    final api = context.read<AppSession>().api;
    final redirect = Uri.encodeQueryComponent('${AppConfig.baseUrl}/login.html');
    for (final provider in ['kakao', 'google']) {
      try {
        final result = await api.get('/auth/$provider/url?redirectUri=$redirect') as Map;
        if (result['configured'] != true && !_localHost) continue;
        if (mounted) setState(() => social[provider] = result);
      } catch (_) {
        // 소셜 로그인 설정을 읽지 못하면 버튼을 숨긴 채 둔다.
      }
    }
  }

  void selectMode(String value) => setState(() {
        mode = value;
        error = null;
      });

  Future<void> run(Future<void> Function() action) async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await action();
    } catch (cause) {
      if (mounted) setState(() => error = '$cause');
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  /// 인증번호 요청: 가입은 문자, 인증번호 로그인은 입력값에 따라 이메일/문자, 비밀번호 재설정은 이메일.
  Future<void> requestCode() async {
    final phone = controllers['phone']!.text.trim();
    final email = controllers['email']!.text.trim();
    Map body;
    if (config.code == 'phone') {
      if (!RegExp(r'^[0-9+\-\s]{9,20}$').hasMatch(phone)) return setState(() => error = '휴대폰 번호를 먼저 입력해 주세요.');
      body = {'channel': 'sms', 'target': phone, 'purpose': 'register'};
    } else if (config.code == 'identifier') {
      if (email.isEmpty) return setState(() => error = '이메일이나 휴대폰 번호를 먼저 입력해 주세요.');
      body = {'channel': email.contains('@') ? 'email' : 'sms', 'target': email, 'purpose': 'login'};
    } else {
      if (!RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(email)) return setState(() => error = '이메일을 먼저 입력해 주세요.');
      body = {'channel': 'email', 'target': email, 'purpose': 'reset_password'};
    }
    setState(() => codeWait = true);
    Future.delayed(const Duration(seconds: 30), () {
      if (mounted) setState(() => codeWait = false);
    });
    try {
      final result = await context.read<AppSession>().api.post('/auth/otp/request', body) as Map;
      if (!mounted) return;
      setState(() => error = null);
      otpFocus.requestFocus();
      // 발송 공급자가 없는 서버만 인증번호를 돌려준다.
      toast(context, result['demoCode'] != null ? '인증번호: ${result['demoCode']} (발송 공급자 미연결)' : '인증번호를 보냈습니다. 가입된 계정이면 곧 도착합니다.');
    } catch (cause) {
      if (mounted) setState(() => error = '$cause');
    }
  }

  Future<void> submit() async {
    final session = context.read<AppSession>();
    final value = {for (final entry in controllers.entries) entry.key: entry.key == 'password' ? entry.value.text : entry.value.text.trim()};
    await run(() async {
      switch (mode) {
        case 'pin':
          await session.loginWithPin(value['pin']!);
        case 'otp':
          await session.loginWithOtp(value['email']!, value['otp']!);
        case 'reset':
          await session.api.post('/auth/password/reset', {'email': value['email'], 'otp': value['otp'], 'password': value['password']});
          if (mounted) toast(context, '비밀번호를 바꿨습니다. 새 비밀번호로 로그인하세요.');
          selectMode('login');
        case 'register':
          final email = value['email']!;
          final name = value['name']!;
          if (!ConsentChecklist.complete(consents)) throw ApiException(400, 'consent_required', '필수 약관에 모두 동의해 주세요');
          await session.api.post('/auth/signup', {
            'consents': consents,
            'phone': value['phone'],
            'password': value['password'],
            'otp': value['otp'],
            if (email.isNotEmpty) 'email': email,
            if (name.isNotEmpty) 'name': name,
          });
          await session.loginWithPassword(email.isNotEmpty ? email : value['phone']!, value['password']!);
        default:
          await session.loginWithPassword(value['email']!, value['password']!);
      }
    });
  }

  Future<void> socialLogin(String provider) async {
    final result = social[provider]!;
    if (result['configured'] == true) {
      await launchUrl(Uri.parse('${result['url']}'), webOnlyWindowName: kIsWeb ? '_self' : null);
      return;
    }
    await run(() => context.read<AppSession>().loginWithSocialDemo(provider));
  }

  @override
  Widget build(BuildContext context) {
    final session = context.watch<AppSession>();
    final dark = session.themeMode == ThemeMode.dark;
    return Scaffold(
      body: SafeArea(
        child: Stack(children: [
          Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(24),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 400),
                child: AutofillGroup(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    const Center(child: HumanAidLogo(size: 112)),
                    const SizedBox(height: 20),
                    const Text(kAppName, textAlign: TextAlign.center, style: TextStyle(fontSize: 30, fontWeight: FontWeight.w700)),
                    const SizedBox(height: 4),
                    Text(kAppSubtitle, textAlign: TextAlign.center, style: TextStyle(fontSize: 14.5, fontWeight: FontWeight.w500, color: context.cs.primary)),
                    const SizedBox(height: 2),
                    Text('by 휴먼에이드 HumanAiD', textAlign: TextAlign.center, style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
                    const SizedBox(height: 10),
                    Text(config.title, textAlign: TextAlign.center, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600)),
                    const SizedBox(height: 6),
                    Text(config.subtitle, textAlign: TextAlign.center, style: TextStyle(color: context.gp.secondaryText)),
                    const SizedBox(height: 24),
                    for (final key in config.fields) ...[_input(key), const SizedBox(height: 14)],
                    if (mode == 'login') ...[_demoAccountBox(), const SizedBox(height: 14)],
                    if (mode == 'register') ...[
                      ConsentChecklist(values: consents, onChanged: (next) => setState(() => consents = next)),
                      const SizedBox(height: 14),
                    ],
                    if (error != null)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 10),
                        child: Text(error!, style: TextStyle(color: context.gp.danger, fontSize: 13.5)),
                      ),
                    FilledButton(
                      onPressed: busy ? null : submit,
                      child: busy
                          ? const SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2.5, color: Colors.white))
                          : Text(config.submit),
                    ),
                    const SizedBox(height: 16),
                    for (final (key, label) in _modeTabs)
                      TextButton(
                        style: TextButton.styleFrom(foregroundColor: key == mode ? context.cs.primary : context.gp.secondaryText),
                        onPressed: () => selectMode(key),
                        child: Text(label, style: TextStyle(fontWeight: key == mode ? FontWeight.w600 : FontWeight.w400)),
                      ),
                    if (social.isNotEmpty) ...[
                      const Divider(height: 24),
                      for (final provider in ['kakao', 'google'])
                        if (social.containsKey(provider))
                          Padding(
                            padding: const EdgeInsets.only(bottom: 8),
                            child: OutlinedButton(
                              onPressed: busy ? null : () => socialLogin(provider),
                              child: Text(provider == 'kakao' ? '카카오로 계속하기' : '구글로 계속하기'),
                            ),
                          ),
                    ],
                    const SizedBox(height: 12),
                    Text(
                      '비밀번호는 서버에 해시 형태로만 저장됩니다. 가입은 휴대폰 문자 인증으로 진행하며, 인증번호 발송 공급자가 연결되지 않은 서버에서는 인증번호를 화면에 바로 보여 줍니다.',
                      textAlign: TextAlign.center,
                      style: TextStyle(fontSize: 12, color: context.gp.secondaryText, height: 1.5),
                    ),
                    Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                      TextButton(onPressed: () => openLegalDoc(context, 'terms'), child: const Text('이용약관')),
                      Text('·', style: TextStyle(color: context.gp.secondaryText)),
                      TextButton(onPressed: () => openLegalDoc(context, 'privacy'), child: const Text('개인정보처리방침', style: TextStyle(fontWeight: FontWeight.w600))),
                    ]),
                    Center(child: _languageMenu()),
                  ]),
                ),
              ),
            ),
          ),
          Positioned(
            top: 8,
            right: 8,
            child: IconButton(
              tooltip: dark ? '라이트 모드로 전환' : '다크 모드로 전환',
              onPressed: session.toggleTheme,
              icon: Icon(dark ? Icons.light_mode_outlined : Icons.dark_mode_outlined),
            ),
          ),
        ]),
      ),
    );
  }

  /// 언어 선택(웹과 같음): 이 빌드는 한국어 화면만 제공한다.
  Widget _languageMenu() {
    return MenuAnchor(
      menuChildren: [
        MenuItemButton(
          trailingIcon: const Icon(Icons.check, size: 18),
          onPressed: () => toast(context, '한국어 화면을 사용 중입니다.'),
          child: const Text('한국어'),
        ),
        MenuItemButton(
          onPressed: () => toast(context, '이 빌드는 한국어 화면만 제공합니다.'),
          child: const Text('영어'),
        ),
      ],
      builder: (context, controller, _) => TextButton(
        onPressed: () => controller.isOpen ? controller.close() : controller.open(),
        child: const Text('언어: 한국어'),
      ),
    );
  }

  Widget _input(String key) {
    final identifier = key == 'identifier';
    final emailCode = config.code == 'identifier' || config.code == 'email';
    Widget? action(bool shown) => shown
        ? TextButton(onPressed: busy || codeWait ? null : requestCode, child: const Text('인증번호 받기'))
        : null;
    return switch (key) {
      'name' => TextField(
          controller: field(key),
          maxLength: 32,
          autofillHints: const [AutofillHints.name],
          decoration: const InputDecoration(labelText: '표시 이름', counterText: ''),
        ),
      'identifier' || 'email' => TextField(
          controller: field(key),
          maxLength: 254,
          keyboardType: TextInputType.emailAddress,
          autofillHints: [identifier ? AutofillHints.username : AutofillHints.email],
          decoration: InputDecoration(
            labelText: identifier ? '이메일 또는 휴대폰 번호' : config.email ?? '이메일',
            counterText: '',
            suffixIcon: action(emailCode),
          ),
        ),
      'phone' => TextField(
          controller: field(key),
          maxLength: 20,
          keyboardType: TextInputType.phone,
          autofillHints: const [AutofillHints.telephoneNumber],
          decoration: InputDecoration(labelText: '휴대폰 번호', counterText: '', suffixIcon: action(config.code == 'phone')),
        ),
      'otp' => TextField(
          controller: field(key),
          focusNode: otpFocus,
          maxLength: 6,
          keyboardType: TextInputType.number,
          autofillHints: const [AutofillHints.oneTimeCode],
          onSubmitted: (_) => submit(),
          decoration: InputDecoration(labelText: config.code == 'phone' ? '문자 인증번호 6자리' : '인증번호 6자리', counterText: ''),
        ),
      'pin' => TextField(
          controller: field(key),
          maxLength: 6,
          obscureText: true,
          keyboardType: TextInputType.number,
          onSubmitted: (_) => submit(),
          decoration: const InputDecoration(labelText: '간편번호 6자리', counterText: ''),
        ),
      _ => TextField(
          controller: field(key),
          maxLength: 64,
          obscureText: true,
          autofillHints: [mode == 'login' ? AutofillHints.password : AutofillHints.newPassword],
          onSubmitted: (_) => submit(),
          decoration: InputDecoration(labelText: config.password ?? '비밀번호', counterText: ''),
        ),
    };
  }

  /// 임시: 테스트 계정 ID·PW 표시. 누르면 입력칸에 채운다.
  Widget _demoAccountBox() {
    return InkWell(
      borderRadius: BorderRadius.circular(10),
      onTap: () => setState(() {
        controllers['email']!.text = _demoId;
        controllers['password']!.text = _demoPassword;
      }),
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
        decoration: BoxDecoration(
          border: Border.all(color: context.cs.primary.withValues(alpha: 0.4)),
          borderRadius: BorderRadius.circular(10),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('테스트 계정 (누르면 자동 입력)', style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
          const SizedBox(height: 6),
          const Text('ID  $_demoId', style: TextStyle(fontSize: 14)),
          const SizedBox(height: 2),
          const Text('PW  $_demoPassword', style: TextStyle(fontSize: 14)),
        ]),
      ),
    );
  }
}

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import 'legal_texts.dart';

/// 휴먼에이드 로고(투명 배경 심볼).
class HumanAidLogo extends StatelessWidget {
  const HumanAidLogo({super.key, this.size = 40});
  final double size;

  @override
  Widget build(BuildContext context) =>
      Image.asset('assets/brand/humanaid_symbol.png', width: size, height: size, fit: BoxFit.contain, semanticLabel: '휴먼에이드 로고');
}

/// 로고 + 'by 휴먼에이드' 한 줄(메뉴 · 설정 · 동의 화면 머리).
class HumanAidMark extends StatelessWidget {
  const HumanAidMark({super.key, this.size = 22});
  final double size;

  @override
  Widget build(BuildContext context) => Row(mainAxisSize: MainAxisSize.min, children: [
        HumanAidLogo(size: size),
        const SizedBox(width: 6),
        Text('by 휴먼에이드 HumanAiD', style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
      ]);
}

/// 약관 본문 한 편을 전체 화면으로 보여 준다.
Future<void> openLegalDoc(BuildContext context, String key) =>
    Navigator.of(context).push(MaterialPageRoute(builder: (_) => LegalDocScreen(doc: legalDoc(key))));

class LegalDocScreen extends StatelessWidget {
  const LegalDocScreen({super.key, required this.doc});
  final LegalDoc doc;

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: Text(doc.title)),
        body: SafeArea(
          child: ListView(padding: const EdgeInsets.fromLTRB(20, 12, 20, 40), children: [
            Center(child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 720), child: LegalBody(doc.body))),
            const SizedBox(height: 24),
            Center(child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 720), child: const CompanyInfo())),
          ]),
        ),
      );
}

/// '## ' 소제목, '- ' 항목, 빈 줄 = 문단.
class LegalBody extends StatelessWidget {
  const LegalBody(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) {
    final children = <Widget>[];
    for (final line in text.trim().split('\n')) {
      if (line.trim().isEmpty) continue;
      if (line.startsWith('## ')) {
        children.add(Padding(
          padding: const EdgeInsets.only(top: 20, bottom: 6),
          child: Text(line.substring(3), style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600)),
        ));
      } else if (line.startsWith('- ')) {
        children.add(Padding(
          padding: const EdgeInsets.only(left: 4, bottom: 4),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            const Text('·  ', style: TextStyle(height: 1.6)),
            Expanded(child: Text(line.substring(2), style: const TextStyle(height: 1.6))),
          ]),
        ));
      } else {
        children.add(Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(line, style: const TextStyle(height: 1.6))));
      }
    }
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children);
  }
}

class CompanyInfo extends StatelessWidget {
  const CompanyInfo({super.key});

  @override
  Widget build(BuildContext context) {
    final style = TextStyle(fontSize: 12, height: 1.6, color: context.gp.secondaryText);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      const HumanAidMark(size: 26),
      const SizedBox(height: 8),
      Text('상호: $kCompanyName · 사업자등록번호: $kCompanyBizNo', style: style),
      Text('주소: $kCompanyAddress', style: style),
      Text('개인정보 보호책임자: $kPrivacyOfficer · $kCompanyEmail', style: style),
      Text('© 2026 HumanAiD. All rights reserved.', style: style),
    ]);
  }
}

/// 필수 동의 체크 묶음(가입 화면 · 로그인 뒤 동의 화면 공용). 만 14세 이상 확인 포함.
class ConsentChecklist extends StatelessWidget {
  const ConsentChecklist({super.key, required this.values, required this.onChanged});
  final Map<String, bool> values;
  final ValueChanged<Map<String, bool>> onChanged;

  static const kinds = ['terms', 'privacy', 'sensitive', 'age14'];
  static bool complete(Map<String, bool> values) => kinds.every((kind) => values[kind] == true);

  @override
  Widget build(BuildContext context) {
    final all = complete(values);
    Widget row(String kind, String label, {String? doc}) => Row(children: [
          Checkbox(value: values[kind] == true, onChanged: (value) => onChanged({...values, kind: value == true})),
          Expanded(
            child: GestureDetector(
              onTap: () => onChanged({...values, kind: values[kind] != true}),
              child: Text.rich(TextSpan(children: [
                TextSpan(text: '[필수] ', style: TextStyle(color: context.cs.primary, fontWeight: FontWeight.w600)),
                TextSpan(text: label),
              ]), style: const TextStyle(fontSize: 13.5)),
            ),
          ),
          if (doc != null) TextButton(onPressed: () => openLegalDoc(context, doc), child: const Text('보기')),
        ]);
    return Container(
      padding: const EdgeInsets.fromLTRB(4, 4, 4, 4),
      decoration: BoxDecoration(border: Border.all(color: context.gp.border), borderRadius: BorderRadius.circular(10)),
      child: Column(children: [
        InkWell(
          borderRadius: BorderRadius.circular(8),
          onTap: () => onChanged({for (final kind in kinds) kind: !all}),
          child: Row(children: [
            Checkbox(value: all, onChanged: (value) => onChanged({for (final kind in kinds) kind: value == true})),
            const Expanded(child: Text('모두 동의합니다', style: TextStyle(fontWeight: FontWeight.w600))),
          ]),
        ),
        const Divider(height: 1),
        for (final doc in legalDocs.where((doc) => doc.required)) row(doc.key, doc.consent!, doc: doc.key),
        row('age14', '만 14세 이상입니다'),
        Padding(
          padding: const EdgeInsets.fromLTRB(12, 2, 12, 8),
          child: Text('AI 건강 컨설턴트로 기록을 보내는 것은 닥터 화면에서 따로 동의를 받습니다.',
              style: TextStyle(fontSize: 11.5, color: context.gp.secondaryText)),
        ),
      ]),
    );
  }
}

/// 로그인 뒤 필수 동의가 빠졌거나 약관이 바뀐 경우 앱 진입 전에 보여 주는 화면.
class ConsentGate extends StatefulWidget {
  const ConsentGate({super.key, required this.child});
  final Widget child;

  @override
  State<ConsentGate> createState() => _ConsentGateState();
}

class _ConsentGateState extends State<ConsentGate> {
  bool? needed;
  Map<String, bool> values = {};
  bool busy = false;

  @override
  void initState() {
    super.initState();
    check();
  }

  Future<void> check() async {
    try {
      final state = await context.read<AppSession>().api.get('/consents') as Map;
      if (mounted) setState(() => needed = (state['missing'] as List).isNotEmpty);
    } catch (_) {
      // 서버가 동의 기능을 모르는 경우 등: 앱 사용을 막지 않는다.
      if (mounted) setState(() => needed = false);
    }
  }

  Future<void> agree() async {
    setState(() => busy = true);
    final ok = await attempt(context, () => context.read<AppSession>().api.put('/consents', {'consents': values}));
    if (!mounted) return;
    setState(() {
      busy = false;
      if (ok) needed = false;
    });
  }

  @override
  Widget build(BuildContext context) {
    if (needed == false) return widget.child;
    if (needed == null) return const Scaffold(body: Center(child: CircularProgressIndicator()));
    return Scaffold(
      body: SafeArea(
        child: Center(
          child: SingleChildScrollView(
            padding: const EdgeInsets.all(24),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 440),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                const Center(child: HumanAidLogo(size: 72)),
                const SizedBox(height: 16),
                const Text('약관 동의가 필요합니다', textAlign: TextAlign.center, style: TextStyle(fontSize: 20, fontWeight: FontWeight.w600)),
                const SizedBox(height: 6),
                Text('헬스케어커넥트는 건강 · 유전정보를 다루기 때문에 아래 동의를 받은 뒤 이용할 수 있습니다. 약관이 바뀌면 다시 여쭙니다.',
                    textAlign: TextAlign.center, style: TextStyle(color: context.gp.secondaryText, height: 1.5)),
                const SizedBox(height: 18),
                ConsentChecklist(values: values, onChanged: (next) => setState(() => values = next)),
                const SizedBox(height: 16),
                FilledButton(onPressed: busy || !ConsentChecklist.complete(values) ? null : agree, child: const Text('동의하고 시작하기')),
                const SizedBox(height: 8),
                TextButton(onPressed: () => context.read<AppSession>().logout(), child: const Text('동의하지 않고 로그아웃')),
                const SizedBox(height: 12),
                const Center(child: HumanAidMark()),
              ]),
            ),
          ),
        ),
      ),
    );
  }
}

/// 설정 › 약관 및 정책: 문서 목록, 내 동의 내역, 회사 정보.
class LegalHub extends StatelessWidget {
  const LegalHub({super.key});

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    const labels = {'terms': '서비스 이용약관', 'privacy': '개인정보 수집 · 이용', 'sensitive': '민감정보(건강 · 유전정보) 처리', 'age14': '만 14세 이상 확인'};
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Section(title: '약관 및 정책', children: [
        for (final doc in legalDocs)
          ListTile(
            contentPadding: EdgeInsets.zero,
            leading: const Icon(Icons.description_outlined),
            title: Text(doc.title),
            trailing: const Icon(Icons.chevron_right),
            onTap: () => openLegalDoc(context, doc.key),
          ),
      ]),
      Section(title: '내 동의 내역', children: [
        Loader<Map>(
          load: () async => await api.get('/consents') as Map,
          builder: (context, state, _) {
            final items = state['items'] as Map;
            return Column(children: [
              for (final entry in labels.entries)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 5),
                  child: Row(children: [
                    Icon((items[entry.key] as Map?)?['agreed'] == true ? Icons.check_circle : Icons.radio_button_unchecked,
                        size: 18, color: (items[entry.key] as Map?)?['agreed'] == true ? const Color(0xFF0AAC23) : context.gp.secondaryText),
                    const SizedBox(width: 8),
                    Expanded(child: Text(entry.value)),
                    Text(
                      (items[entry.key] as Map?)?['at'] == null ? '미동의' : '${DateTime.parse('${(items[entry.key] as Map)['at']}').toLocal().toIso8601String().substring(0, 10)} 동의',
                      style: TextStyle(fontSize: 12, color: context.gp.secondaryText),
                    ),
                  ]),
                ),
            ]);
          },
        ),
      ]),
      Section(title: '회사 정보', children: const [CompanyInfo()]),
    ]);
  }
}

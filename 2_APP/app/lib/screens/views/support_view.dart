import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';

const _categories = {'general': '일반 문의', 'bug': '오류 신고', 'account': '계정', 'report': '신고'};

/// 고객센터(웹 mountSupport): 문의하기 · 내 문의 내역.
class SupportView extends StatefulWidget {
  const SupportView({super.key});

  @override
  State<SupportView> createState() => _SupportViewState();
}

class _SupportViewState extends State<SupportView> {
  final title = TextEditingController();
  final body = TextEditingController();
  String category = 'general';
  final loader = GlobalKey<LoaderState>();

  @override
  void dispose() {
    title.dispose();
    body.dispose();
    super.dispose();
  }

  Future<void> submit() async {
    if (title.text.trim().isEmpty || body.text.trim().isEmpty) return;
    final ok = await attempt(context, () => context.read<AppSession>().api.post('/support', {
          'category': category,
          'title': title.text,
          'body': body.text,
        }));
    if (!ok || !mounted) return;
    toast(context, '문의를 접수했습니다.');
    title.clear();
    body.clear();
    loader.currentState?.reload();
  }

  @override
  Widget build(BuildContext context) {
    final session = context.read<AppSession>();
    return Loader<List<Map>>(
      key: loader,
      load: () async => ((await session.api.get('/support')) as List).cast<Map>(),
      builder: (context, tickets, _) => WorkspaceList(children: [
        Section(title: '문의하기', children: [
          LabeledSelect<String>(
            label: '유형',
            value: category,
            items: [for (final entry in _categories.entries) (entry.key, entry.value)],
            onChanged: (value) => setState(() => category = value),
          ),
          LabeledField(label: '제목', controller: title, maxLength: 100),
          LabeledField(label: '내용', controller: body, maxLength: 4000, maxLines: 6),
          FormFooter(
            note: '${session.user['email'] ?? session.user['phone'] ?? ''} 계정으로 접수됩니다. 파일 첨부와 답변 알림은 아직 지원하지 않습니다.',
            actions: [SaveButton('보내기', onPressed: submit)],
          ),
        ]),
        Section(title: '내 문의 내역', trailing: CountChip('${tickets.length}'), padding: false, children: [
          if (tickets.isEmpty) const EmptyHint('문의 내역이 없습니다.'),
          for (final ticket in tickets)
            ListTile(
              title: Text('${ticket['title']}', style: const TextStyle(fontWeight: FontWeight.w500)),
              subtitle: Text('${_categories[ticket['category']] ?? ticket['category']} · ${ticket['status'] == 'received' ? '접수됨' : ticket['status']}'),
              trailing: Text(dateTimeShort(ticket['createdAt']), style: TextStyle(color: context.gp.secondaryText)),
            ),
        ]),
      ]),
    );
  }
}

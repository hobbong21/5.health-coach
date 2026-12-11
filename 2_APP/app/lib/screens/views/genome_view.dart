import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';
import 'relations_view.dart' show relationLabel;

/// 헬스케어 › 유전체 결과(/api/care/genome).
/// 검사 기관이 준 결과를 그대로 보관 · 열람 · 가족 공유만 한다. 앱은 해석 · 위험도 계산을 하지 않는다.
class GenomeTab extends StatefulWidget {
  const GenomeTab({super.key});

  @override
  State<GenomeTab> createState() => _GenomeTabState();
}

class _GenomeTabState extends State<GenomeTab> {
  final loader = GlobalKey<LoaderState<(Map, List<Map>, List<Map>)>>();

  Future<void> reload() async => loader.currentState?.reload();

  Future<void> editReport(Map data, [Map? existing]) async {
    final saved = await showDialog<bool>(context: context, builder: (_) => _ReportForm(meta: data, existing: existing));
    if (saved == true) await reload();
  }

  Future<void> uploadFile(Map data) async {
    final picked = await FilePicker.pickFiles(type: FileType.custom, allowedExtensions: const ['txt', 'zip', 'pdf', 'jpg', 'jpeg', 'png']);
    final file = picked.firstOrNull;
    if (file == null || !mounted) return;
    final Uint8List bytes = await file.readAsBytes();
    if (bytes.length > 50 * 1024 * 1024) {
      if (mounted) toast(context, '50MB 이하 파일만 올릴 수 있습니다.');
      return;
    }
    if (!mounted) return;
    final provider = await showDialog<String>(
      context: context,
      builder: (context) => SimpleDialog(
        title: const Text('어디서 받은 파일인가요?'),
        children: [
          for (final name in ((data['providers'] as List?) ?? const []).cast<String>())
            SimpleDialogOption(onPressed: () => Navigator.pop(context, name), child: Text(name)),
        ],
      ),
    );
    if (provider == null || !mounted) return;
    final ext = (file.extension ?? '').toLowerCase();
    final mime = switch (ext) {
      'txt' => 'text/plain',
      'zip' => 'application/zip',
      'pdf' => 'application/pdf',
      'png' => 'image/png',
      _ => 'image/jpeg',
    };
    final api = context.read<AppSession>().api;
    final ok = await attempt(context, () => api.uploadWith('/care/genome/files', bytes, mime, {
          'x-filename': Uri.encodeComponent(file.name),
          'x-provider': Uri.encodeComponent(provider),
        }));
    if (ok && mounted) {
      toast(context, '파일을 보관했습니다.');
      await reload();
    }
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<(Map, List<Map>, List<Map>)>(
      key: loader,
      load: () async {
        final results = await Future.wait([api.get('/care/genome'), api.get('/relations/me?kind=family'), api.get('/care/genome/family')]);
        final relations = results[1];
        final list = (relations is List ? relations : (relations as Map)['relations'] as List? ?? const []).cast<Map>();
        return (
          results[0] as Map,
          list.where((relation) => relation['status'] == 'confirmed' && '${(relation['to'] as Map?)?['id'] ?? ''}'.isNotEmpty).toList(),
          ((results[2] as Map)['members'] as List).cast<Map>(),
        );
      },
      builder: (context, loaded, _) {
        final (data, family, sharedToMe) = loaded;
        final reports = (data['reports'] as List).cast<Map>();
        final files = (data['files'] as List).cast<Map>();
        return WorkspaceList(children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
            child: Notice('${data['notice']}'),
          ),
          Section(
            title: '내 검사 보고서',
            trailing: CountChip('${reports.length}건'),
            children: [
              if (reports.isEmpty)
                EmptyHint('검사 기관에서 받은 결과지의 항목을 옮겨 적어 보관하세요.',
                    icon: Icons.science_outlined, actionLabel: '보고서 추가하기', onAction: () => editReport(data))
              else ...[
                for (final report in reports) _ReportTile(report: report, onEdit: () => editReport(data, report), onChanged: reload),
                const SizedBox(height: 8),
                Align(
                  alignment: Alignment.centerLeft,
                  child: QuietButton('보고서 추가하기', onPressed: () => editReport(data)),
                ),
              ],
            ],
          ),
          Section(
            title: '원본 파일',
            trailing: CountChip('${files.length}개'),
            children: [
              Text('23andMe · AncestryDNA 원시 데이터(txt · zip)나 결과지(PDF · 사진)를 그대로 보관합니다. 앱은 파일 내용을 해석하지 않습니다.',
                  style: TextStyle(fontSize: 13, color: context.gp.secondaryText, height: 1.45)),
              const SizedBox(height: 10),
              for (final file in files) _FileRow(file: file, onDeleted: reload),
              const SizedBox(height: 6),
              OutlinedButton.icon(
                onPressed: () => uploadFile(data),
                icon: const Icon(Icons.upload_file, size: 18),
                label: const Text('파일 올리기(50MB 이하)'),
              ),
              const SizedBox(height: 6),
              Text('사용 중 ${fileSize((data['quota'] as Map)['used'])} / ${fileSize((data['quota'] as Map)['max'])}',
                  style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
            ],
          ),
          _GenomeSharing(family: family, shares: (data['shares'] as List).cast<Map>()),
          if (sharedToMe.isNotEmpty)
            Section(
              title: '가족이 공유한 유전체 결과',
              trailing: CountChip('${sharedToMe.length}명'),
              children: [
                for (final member in sharedToMe) _SharedMember(member: member),
              ],
            ),
          const SizedBox(height: 24),
        ]);
      },
    );
  }
}

String fileSize(dynamic bytes) {
  final value = (bytes as num?)?.toDouble() ?? 0;
  if (value >= 1024 * 1024) return '${(value / 1024 / 1024).toStringAsFixed(1)}MB';
  if (value >= 1024) return '${(value / 1024).toStringAsFixed(0)}KB';
  return '${value.toInt()}B';
}

/// 안내 띠(정보 · 해석 안 함 고지)
class Notice extends StatelessWidget {
  const Notice(this.text, {super.key});
  final String text;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.all(12),
        decoration: BoxDecoration(color: context.cs.primary.withValues(alpha: .07), borderRadius: BorderRadius.circular(12)),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(Icons.info_outline, size: 18, color: context.cs.primary),
          const SizedBox(width: 8),
          Expanded(child: Text(text, style: const TextStyle(fontSize: 13, height: 1.45))),
        ]),
      );
}

class _ReportTile extends StatelessWidget {
  const _ReportTile({required this.report, required this.onEdit, required this.onChanged});
  final Map report;
  final VoidCallback onEdit;
  final Future<void> Function() onChanged;

  @override
  Widget build(BuildContext context) {
    final variants = (report['variants'] as List).cast<Map>();
    return ExpansionTile(
      tilePadding: EdgeInsets.zero,
      title: Text('${report['provider']}${report['testName'] != null ? ' · ${report['testName']}' : ''}', style: const TextStyle(fontWeight: FontWeight.w600)),
      subtitle: Text('${report['testedAt'] != null ? '검사 ${report['testedAt']} · ' : ''}항목 ${variants.length}개'),
      childrenPadding: const EdgeInsets.only(bottom: 8),
      children: [
        for (final variant in variants)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              CountChip('${variant['categoryLabel']}'),
              const SizedBox(width: 8),
              Expanded(
                child: Text.rich(TextSpan(children: [
                  if (variant['gene'] != null) TextSpan(text: '${variant['gene']} ', style: const TextStyle(fontWeight: FontWeight.w600)),
                  if (variant['rsid'] != null) TextSpan(text: '${variant['rsid']} ', style: TextStyle(color: context.gp.secondaryText)),
                  if (variant['genotype'] != null) TextSpan(text: '(${variant['genotype']}) ', style: TextStyle(color: context.gp.secondaryText)),
                  TextSpan(text: '${variant['finding']}'),
                ])),
              ),
            ]),
          ),
        if (report['note'] != null)
          Padding(
            padding: const EdgeInsets.only(top: 4),
            child: Text('메모: ${report['note']}', style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
          ),
        Row(children: [
          QuietButton('고치기', onPressed: onEdit),
          QuietButton('지우기', danger: true, onPressed: () async {
            if (!await confirm(context, '보고서 지우기', '이 보고서와 항목을 지웁니다. 연결된 원본 파일은 남습니다.', action: '지우기', danger: true)) return;
            if (!context.mounted) return;
            if (await attempt(context, () => context.read<AppSession>().api.delete('/care/genome/reports/${report['id']}'))) await onChanged();
          }),
        ]),
      ],
    );
  }
}

class _FileRow extends StatelessWidget {
  const _FileRow({required this.file, required this.onDeleted});
  final Map file;
  final Future<void> Function() onDeleted;

  @override
  Widget build(BuildContext context) => ListTile(
        contentPadding: EdgeInsets.zero,
        leading: Icon(file['mime'] == 'text/plain' || file['mime'] == 'application/zip' ? Icons.dataset_outlined : Icons.description_outlined),
        title: Text('${file['filename']}', maxLines: 1, overflow: TextOverflow.ellipsis),
        subtitle: Text([
          '${file['provider']}',
          fileSize(file['size']),
          if (file['snpRows'] != null) 'SNP ${file['snpRows']}줄',
          dateText(file['createdAt']),
        ].join(' · ')),
        trailing: Row(mainAxisSize: MainAxisSize.min, children: [
          IconButton(
            tooltip: '받기',
            icon: const Icon(Icons.download_outlined),
            onPressed: () => downloadGenomeFile(context, file),
          ),
          IconButton(
            tooltip: '지우기',
            icon: Icon(Icons.delete_outline, color: context.gp.danger),
            onPressed: () async {
              if (!await confirm(context, '파일 지우기', '${file['filename']}을(를) 서버에서 지웁니다.', action: '지우기', danger: true)) return;
              if (!context.mounted) return;
              if (await attempt(context, () => context.read<AppSession>().api.delete('/care/genome/files/${file['id']}'))) await onDeleted();
            },
          ),
        ]),
      );
}

Future<void> downloadGenomeFile(BuildContext context, Map file) async {
  final api = context.read<AppSession>().api;
  List<int>? bytes;
  if (!await attempt(context, () async => bytes = await api.getBytes('/care/genome/files/${file['id']}'))) return;
  try {
    await FilePicker.saveFile(fileName: '${file['filename']}', bytes: Uint8List.fromList(bytes!), mimeType: '${file['mime']}');
  } catch (error) {
    if (context.mounted) toast(context, '파일을 저장하지 못했습니다: $error');
  }
}

/// 유전체 결과 가족 공유(건강정보 공유와 따로). 없음 · 보고서만 · 원본 파일까지
class _GenomeSharing extends StatefulWidget {
  const _GenomeSharing({required this.family, required this.shares});
  final List<Map> family;
  final List<Map> shares;

  @override
  State<_GenomeSharing> createState() => _GenomeSharingState();
}

class _GenomeSharingState extends State<_GenomeSharing> {
  late final scopes = {for (final share in widget.shares) '${share['userId']}': '${share['scope']}'};
  final busy = <String>{};

  Future<void> change(String id, String scope) async {
    setState(() => busy.add(id));
    final ok = await attempt(context, () => context.read<AppSession>().api.put('/care/genome/shares/$id', {'scope': scope}));
    if (!mounted) return;
    setState(() {
      busy.remove(id);
      if (ok) scope == 'none' ? scopes.remove(id) : scopes[id] = scope;
    });
  }

  @override
  Widget build(BuildContext context) => Section(
        title: '가족에게 공유',
        trailing: CountChip('${scopes.length}명에게 공유 중'),
        children: [
          if (widget.family.isEmpty)
            Text('수락된 가족이 없어 공유할 사람이 없습니다.', style: TextStyle(color: context.gp.secondaryText))
          else
            for (final relation in widget.family)
              Builder(builder: (context) {
                final to = relation['to'] as Map;
                final id = '${to['id']}';
                return Padding(
                  padding: const EdgeInsets.symmetric(vertical: 4),
                  child: Row(children: [
                    Expanded(child: Text('${to['name'] ?? '?'} · ${relationLabel(relation)}', style: const TextStyle(fontWeight: FontWeight.w500))),
                    DropdownButton<String>(
                      value: scopes[id] ?? 'none',
                      onChanged: busy.contains(id) ? null : (value) => change(id, value ?? 'none'),
                      items: const [
                        DropdownMenuItem(value: 'none', child: Text('공유 안 함')),
                        DropdownMenuItem(value: 'summary', child: Text('보고서 항목만')),
                        DropdownMenuItem(value: 'files', child: Text('원본 파일까지')),
                      ],
                    ),
                  ]),
                );
              }),
          const SizedBox(height: 4),
          Text('유전정보는 건강정보 공유와 따로 정합니다. 보고서의 개인 메모는 공유되지 않고, 가족 관계를 끊으면 공유도 바로 멈춥니다.',
              style: TextStyle(fontSize: 12.5, height: 1.5, color: context.gp.secondaryText)),
        ],
      );
}

class _SharedMember extends StatelessWidget {
  const _SharedMember({required this.member});
  final Map member;

  @override
  Widget build(BuildContext context) {
    final reports = (member['reports'] as List).cast<Map>();
    final files = (member['files'] as List).cast<Map>();
    return ExpansionTile(
      tilePadding: EdgeInsets.zero,
      title: Text('${(member['user'] as Map)['name']}', style: const TextStyle(fontWeight: FontWeight.w600)),
      subtitle: Text('보고서 ${reports.length}건${files.isNotEmpty ? ' · 파일 ${files.length}개' : ''} · ${member['scope'] == 'files' ? '원본 파일까지' : '보고서 항목만'}'),
      children: [
        for (final report in reports)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('${report['provider']}${report['testedAt'] != null ? ' · ${report['testedAt']}' : ''}', style: const TextStyle(fontWeight: FontWeight.w600)),
              for (final variant in (report['variants'] as List).cast<Map>())
                Text('· ${variant['categoryLabel']} ${variant['gene'] ?? ''} ${variant['genotype'] != null ? '(${variant['genotype']})' : ''} ${variant['finding']}',
                    style: const TextStyle(fontSize: 13, height: 1.5)),
            ]),
          ),
        for (final file in files)
          ListTile(
            contentPadding: EdgeInsets.zero,
            dense: true,
            leading: const Icon(Icons.description_outlined),
            title: Text('${file['filename']}'),
            trailing: IconButton(icon: const Icon(Icons.download_outlined), onPressed: () => downloadGenomeFile(context, file)),
          ),
      ],
    );
  }
}

/// 보고서 추가 · 고치기: 기관 · 검사명 · 검사일 + 항목(분류 · 유전자 · rsID · 유전형 · 보고서 문구)
class _ReportForm extends StatefulWidget {
  const _ReportForm({required this.meta, this.existing});
  final Map meta;
  final Map? existing;

  @override
  State<_ReportForm> createState() => _ReportFormState();
}

class _Row {
  _Row([Map? from])
      : category = '${from?['category'] ?? 'pgx'}',
        gene = TextEditingController(text: '${from?['gene'] ?? ''}'),
        rsid = TextEditingController(text: '${from?['rsid'] ?? ''}'),
        genotype = TextEditingController(text: '${from?['genotype'] ?? ''}'),
        finding = TextEditingController(text: '${from?['finding'] ?? ''}');
  String category;
  final TextEditingController gene, rsid, genotype, finding;
  void dispose() {
    for (final c in [gene, rsid, genotype, finding]) {
      c.dispose();
    }
  }
}

class _ReportFormState extends State<_ReportForm> {
  late String provider = '${widget.existing?['provider'] ?? (widget.meta['providers'] as List).first}';
  late final testName = TextEditingController(text: '${widget.existing?['testName'] ?? ''}');
  late final testedAt = TextEditingController(text: '${widget.existing?['testedAt'] ?? ''}');
  late final note = TextEditingController(text: '${widget.existing?['note'] ?? ''}');
  late final rows = [
    for (final variant in ((widget.existing?['variants'] as List?) ?? const []).cast<Map>()) _Row(variant),
  ];
  bool busy = false;

  @override
  void initState() {
    super.initState();
    if (rows.isEmpty) rows.add(_Row());
  }

  @override
  void dispose() {
    testName.dispose();
    testedAt.dispose();
    note.dispose();
    for (final row in rows) {
      row.dispose();
    }
    super.dispose();
  }

  Future<void> save() async {
    final body = {
      'provider': provider,
      'testName': testName.text.trim(),
      if (testedAt.text.trim().isNotEmpty) 'testedAt': testedAt.text.trim(),
      'note': note.text.trim(),
      'variants': [
        for (final row in rows)
          if (row.finding.text.trim().isNotEmpty)
            {
              'category': row.category,
              'gene': row.gene.text.trim(),
              'rsid': row.rsid.text.trim(),
              'genotype': row.genotype.text.trim(),
              'finding': row.finding.text.trim(),
            },
      ],
    };
    setState(() => busy = true);
    final api = context.read<AppSession>().api;
    final id = widget.existing?['id'];
    final ok = await attempt(context, () => id == null ? api.post('/care/genome/reports', body) : api.put('/care/genome/reports/$id', body));
    if (!mounted) return;
    setState(() => busy = false);
    if (ok) Navigator.pop(context, true);
  }

  @override
  Widget build(BuildContext context) {
    final categories = (widget.meta['categories'] as Map).cast<String, dynamic>();
    final providers = (widget.meta['providers'] as List).cast<String>();
    return AlertDialog(
      title: Text(widget.existing == null ? '유전체 보고서 추가' : '유전체 보고서 고치기'),
      content: SizedBox(
        width: 560,
        child: SingleChildScrollView(
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
            DropdownButtonFormField<String>(
              initialValue: providers.contains(provider) ? provider : providers.last,
              decoration: const InputDecoration(labelText: '검사 기관(제공처)'),
              items: [for (final name in providers) DropdownMenuItem(value: name, child: Text(name))],
              onChanged: (value) => provider = value ?? provider,
            ),
            TextField(controller: testName, decoration: const InputDecoration(labelText: '검사 이름(선택)')),
            TextField(controller: testedAt, decoration: const InputDecoration(labelText: '검사일(선택)', hintText: 'YYYY-MM-DD')),
            const SizedBox(height: 14),
            Text('보고서 항목 — 보고서에 적힌 그대로 옮겨 주세요', style: TextStyle(fontWeight: FontWeight.w600, color: context.cs.primary)),
            for (final (index, row) in rows.indexed)
              Card(
                margin: const EdgeInsets.only(top: 8),
                child: Padding(
                  padding: const EdgeInsets.fromLTRB(12, 4, 4, 10),
                  child: Column(children: [
                    Row(children: [
                      Expanded(
                        child: DropdownButton<String>(
                          isExpanded: true,
                          value: row.category,
                          items: [for (final entry in categories.entries) DropdownMenuItem(value: entry.key, child: Text('${entry.value}'))],
                          onChanged: (value) => setState(() => row.category = value ?? row.category),
                        ),
                      ),
                      IconButton(
                        tooltip: '항목 빼기',
                        icon: const Icon(Icons.close),
                        onPressed: rows.length == 1 ? null : () => setState(() => rows.removeAt(index).dispose()),
                      ),
                    ]),
                    Row(children: [
                      Expanded(child: TextField(controller: row.gene, decoration: const InputDecoration(labelText: '유전자', hintText: 'CYP2C19'))),
                      const SizedBox(width: 8),
                      Expanded(child: TextField(controller: row.rsid, decoration: const InputDecoration(labelText: 'rsID', hintText: 'rs4244285'))),
                      const SizedBox(width: 8),
                      Expanded(child: TextField(controller: row.genotype, decoration: const InputDecoration(labelText: '유전형', hintText: 'AG'))),
                    ]),
                    TextField(controller: row.finding, maxLines: 2, decoration: const InputDecoration(labelText: '보고서 문구(결과)')),
                  ]),
                ),
              ),
            Align(
              alignment: Alignment.centerLeft,
              child: TextButton.icon(onPressed: () => setState(() => rows.add(_Row())), icon: const Icon(Icons.add), label: const Text('항목 더하기')),
            ),
            TextField(controller: note, maxLines: 2, decoration: const InputDecoration(labelText: '내 메모(가족에게 공유되지 않음)')),
          ]),
        ),
      ),
      actions: [
        TextButton(onPressed: busy ? null : () => Navigator.pop(context, false), child: const Text('취소')),
        FilledButton(onPressed: busy ? null : save, child: Text(busy ? '저장 중…' : '저장하기')),
      ],
    );
  }
}

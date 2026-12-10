import 'dart:typed_data';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:printing/printing.dart';
import 'package:provider/provider.dart';

import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/charts.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';

/// 헬스케어 › 검진 맨 위: 내 건강검진 기록(서버 /api/care/checkups).
/// - 건강보험공단에서 불러오기(연동 준비 중이면 안내)
/// - 결과지 올리기(PDF · 사진) → 결과지만 두거나 수치를 함께 적기
/// - 직접 입력: 공단 표준 항목(혈압 · 혈당 · 콜레스테롤 · 간 · 신장 · 소변 등)
/// 항목 판정(정상A · 정상B · 질환의심)은 서버가 공단 판정 기준으로 계산한 참고값이다.
class CheckupRecords extends StatefulWidget {
  const CheckupRecords({super.key});

  @override
  State<CheckupRecords> createState() => _CheckupRecordsState();
}

Color flagColor(BuildContext context, String? flag) => switch (flag) {
      'suspect' => context.gp.danger,
      'normalB' => const Color(0xFFE89A2E),
      'normalA' => const Color(0xFF2BA57A),
      _ => context.gp.secondaryText,
    };
String flagLabel(String? flag) => switch (flag) { 'suspect' => '질환의심', 'normalB' => '경계', 'normalA' => '정상', _ => '' };

class _CheckupRecordsState extends State<CheckupRecords> {
  final loader = GlobalKey<LoaderState>();
  bool syncing = false;

  Future<void> syncNhis() async {
    setState(() => syncing = true);
    final result = await guard(context, () => context.read<AppSession>().api.post('/care/checkups/sync/nhis')) as Map?;
    if (!mounted) return;
    setState(() => syncing = false);
    if (result == null) return;
    toast(context, '공단에서 ${result['received']}건을 받아 새로 ${result['added']}건 저장했습니다.');
    loader.currentState?.reload();
  }

  /// 결과지 파일을 올리고 그 파일로 검진 기록 입력 창을 연다.
  Future<void> uploadFile() async {
    final picked = await FilePicker.pickFiles(type: FileType.custom, allowedExtensions: const ['pdf', 'jpg', 'jpeg', 'png']);
    final file = picked.firstOrNull;
    if (file == null || !mounted) return;
    final bytes = await file.readAsBytes();
    if (bytes.length > 10 * 1024 * 1024) {
      if (mounted) toast(context, '10MB 이하 파일만 올릴 수 있습니다.');
      return;
    }
    if (!mounted) return;
    final ext = (file.extension ?? '').toLowerCase();
    final mime = ext == 'pdf' ? 'application/pdf' : ext == 'png' ? 'image/png' : 'image/jpeg';
    final saved = await guard(context, () => context.read<AppSession>().api.upload('/care/checkup-files', bytes, mime, file.name)) as Map?;
    if (saved == null || !mounted) return;
    await editCheckup(fileIds: ['${(saved['file'] as Map)['id']}'], fileName: file.name);
  }

  Future<void> editCheckup({Map? existing, List<String> fileIds = const [], String? fileName}) async {
    final api = context.read<AppSession>().api;
    final meta = await guard(context, () => api.get('/care/checkup-items')) as Map?;
    if (meta == null || !mounted) return;
    final saved = await showDialog<bool>(
      context: context,
      builder: (_) => _CheckupForm(meta: meta, existing: existing, fileIds: fileIds, fileName: fileName),
    );
    if (saved == true) loader.currentState?.reload();
  }

  Future<void> openDetail(String id) async {
    final api = context.read<AppSession>().api;
    final data = await guard(context, () => api.get('/care/checkups/$id')) as Map?;
    if (data == null || !mounted) return;
    final changed = await showDialog<String>(context: context, builder: (_) => _CheckupDetail(data: data));
    if (!mounted) return;
    if (changed == 'edit') await editCheckup(existing: data['checkup'] as Map);
    if (changed != null) loader.currentState?.reload();
  }

  @override
  Widget build(BuildContext context) {
    final api = context.read<AppSession>().api;
    return Loader<Map>(
      key: loader,
      load: () async => await api.get('/care/checkups') as Map,
      builder: (context, data, _) {
        final checkups = (data['checkups'] as List).cast<Map>();
        final nhis = (data['provider'] as Map)['nhis'] == true;
        return Section(
          title: '내 건강검진 기록',
          trailing: CountChip('${checkups.length}건'),
          children: [
            Wrap(spacing: 8, runSpacing: 8, children: [
              FilledButton.tonalIcon(
                onPressed: syncing ? null : syncNhis,
                icon: const Icon(Icons.cloud_download_outlined, size: 18),
                label: Text(syncing ? '불러오는 중…' : '건강보험공단에서 불러오기'),
              ),
              OutlinedButton.icon(onPressed: uploadFile, icon: const Icon(Icons.upload_file, size: 18), label: const Text('결과지 올리기(PDF·사진)')),
              OutlinedButton.icon(onPressed: () => editCheckup(), icon: const Icon(Icons.edit_note, size: 18), label: const Text('직접 입력')),
            ]),
            if (!nhis)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Text('공단 자동 연동은 준비 중입니다. 지금은 The건강보험 앱 › 건강검진 결과에서 결과지를 저장해 올리거나, 수치를 직접 적어 주세요.',
                    style: TextStyle(fontSize: 12.5, height: 1.5, color: context.gp.secondaryText)),
              ),
            const SizedBox(height: 8),
            if (checkups.isEmpty)
              const EmptyHint('아직 저장된 검진 기록이 없습니다.', icon: Icons.assignment_outlined)
            else
              for (final (index, checkup) in checkups.indexed) ...[
                if (index > 0) const Divider(height: 18),
                InkWell(
                  borderRadius: BorderRadius.circular(10),
                  onTap: () => openDetail('${checkup['id']}'),
                  child: Padding(
                    padding: const EdgeInsets.symmetric(vertical: 4),
                    child: Row(children: [
                      Icon(checkup['source'] == 'nhis' ? Icons.verified_outlined : (checkup['files'] as List).isNotEmpty ? Icons.description_outlined : Icons.edit_note,
                          color: context.cs.primary),
                      const SizedBox(width: 10),
                      Expanded(
                        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                          Text('${checkup['examDate']} · ${checkup['kindLabel']}', style: const TextStyle(fontWeight: FontWeight.w600)),
                          Text(
                            [
                              if (checkup['agency'] != null) '${checkup['agency']}',
                              '항목 ${(checkup['counts'] as Map)['items']}개',
                              if ((checkup['files'] as List).isNotEmpty) '결과지 ${(checkup['files'] as List).length}',
                              if (checkup['source'] == 'nhis') '공단 연동',
                            ].join(' · '),
                            style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText),
                          ),
                        ]),
                      ),
                      if (checkup['judgementLabel'] != null) CountChip('${checkup['judgementLabel']}'),
                      if (((checkup['counts'] as Map)['suspect'] as int) > 0) ...[
                        const SizedBox(width: 4),
                        _Pill('의심 ${(checkup['counts'] as Map)['suspect']}', flagColor(context, 'suspect')),
                      ],
                      if (((checkup['counts'] as Map)['normalB'] as int) > 0) ...[
                        const SizedBox(width: 4),
                        _Pill('경계 ${(checkup['counts'] as Map)['normalB']}', flagColor(context, 'normalB')),
                      ],
                      Icon(Icons.chevron_right, color: context.gp.secondaryText),
                    ]),
                  ),
                ),
              ],
          ],
        );
      },
    );
  }
}

class _Pill extends StatelessWidget {
  const _Pill(this.label, this.color);
  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
        padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2),
        decoration: BoxDecoration(color: color.withValues(alpha: .12), borderRadius: BorderRadius.circular(10)),
        child: Text(label, style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w700, color: color)),
      );
}

/// 검진 상세: 항목별 값 · 판정 · 이전 검진과 비교 · 결과지 열기.
class _CheckupDetail extends StatelessWidget {
  const _CheckupDetail({required this.data});
  final Map data;

  Future<void> openFile(BuildContext context, Map file) async {
    final bytes = await guard(context, () => context.read<AppSession>().api.getBytes('/care/checkup-files/${file['id']}'));
    if (bytes == null || !context.mounted) return;
    final data = Uint8List.fromList(bytes);
    if (file['mime'] == 'application/pdf') {
      await Printing.sharePdf(bytes: data, filename: '${file['filename']}');
    } else {
      await showDialog(context: context, builder: (_) => Dialog(child: InteractiveViewer(child: Image.memory(data))));
    }
  }

  @override
  Widget build(BuildContext context) {
    final checkup = data['checkup'] as Map;
    final trends = data['trends'] as Map;
    final items = (checkup['items'] as List).cast<Map>();
    final files = (checkup['files'] as List).cast<Map>();
    return AlertDialog(
      title: Text('${checkup['examDate']} ${checkup['kindLabel']}'),
      content: SizedBox(
        width: 480,
        child: SingleChildScrollView(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(
              [
                if (checkup['agency'] != null) '${checkup['agency']}',
                if (checkup['judgementLabel'] != null) '종합판정 ${checkup['judgementLabel']}',
                checkup['source'] == 'nhis' ? '건강보험공단 연동' : checkup['source'] == 'file' ? '결과지' : '직접 입력',
              ].join(' · '),
              style: TextStyle(color: context.gp.secondaryText),
            ),
            if (checkup['opinion'] != null) ...[const SizedBox(height: 8), Text('${checkup['opinion']}', style: const TextStyle(height: 1.5))],
            _CheckupTrends(items: items, trends: trends),
            const SizedBox(height: 12),
            if (items.isEmpty) const Text('적어 둔 수치가 없습니다. 결과지를 보며 수정에서 수치를 적으면 판정과 추이를 볼 수 있어요.'),
            for (final item in items) ...[
              Padding(
                padding: const EdgeInsets.symmetric(vertical: 5),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Expanded(flex: 4, child: Text('${item['name']}', style: const TextStyle(fontWeight: FontWeight.w600))),
                  Expanded(
                    flex: 4,
                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('${item['value']}${item['unit'] == null ? '' : ' ${item['unit']}'}'),
                      if (((trends[item['code']] as List?) ?? const []).length > 1)
                        Text('추이 ${(trends[item['code']] as List).map((point) => '${(point as Map)['value']}').join(' → ')}',
                            style: TextStyle(fontSize: 11.5, color: context.gp.secondaryText)),
                    ]),
                  ),
                  SizedBox(width: 64, child: item['flag'] == null ? const SizedBox() : _Pill(flagLabel(item['flag'] as String?), flagColor(context, item['flag'] as String?))),
                ]),
              ),
            ],
            if (files.isNotEmpty) ...[
              const Divider(height: 24),
              for (final file in files)
                ListTile(
                  contentPadding: EdgeInsets.zero,
                  leading: Icon(file['mime'] == 'application/pdf' ? Icons.picture_as_pdf_outlined : Icons.image_outlined),
                  title: Text('${file['filename']}'),
                  subtitle: Text('${((file['size'] as num) / 1024).toStringAsFixed(0)}KB'),
                  trailing: const Icon(Icons.open_in_new),
                  onTap: () => openFile(context, file),
                ),
            ],
            const SizedBox(height: 8),
            Text('판정은 국민건강보험공단 일반건강검진 판정 기준을 참고한 값이며 진단이 아닙니다. 결과지의 판정과 의사 소견을 우선하세요.',
                style: TextStyle(fontSize: 11.5, height: 1.5, color: context.gp.secondaryText)),
          ]),
        ),
      ),
      actions: [
        TextButton(
          onPressed: () async {
            if (await confirm(context, '검진 기록 지우기', '이 검진 기록과 올린 결과지를 지웁니다.', action: '지우기', danger: true) &&
                context.mounted &&
                await attempt(context, () => context.read<AppSession>().api.delete('/care/checkups/${checkup['id']}')) &&
                context.mounted) {
              Navigator.pop(context, 'deleted');
            }
          },
          child: Text('지우기', style: TextStyle(color: context.gp.danger)),
        ),
        if (checkup['source'] != 'nhis') TextButton(onPressed: () => Navigator.pop(context, 'edit'), child: const Text('수정')),
        FilledButton(onPressed: () => Navigator.pop(context), child: const Text('닫기')),
      ],
    );
  }
}

/// 검진 입력 창: 검진일 · 종류 · 종합판정 · 기관 · 표준 항목(묶음별) · 소견.
class _CheckupForm extends StatefulWidget {
  const _CheckupForm({required this.meta, this.existing, this.fileIds = const [], this.fileName});
  final Map meta;
  final Map? existing;
  final List<String> fileIds;
  final String? fileName;

  @override
  State<_CheckupForm> createState() => _CheckupFormState();
}

class _CheckupFormState extends State<_CheckupForm> {
  late final date = TextEditingController(text: widget.existing?['examDate'] as String? ?? '');
  late final agency = TextEditingController(text: widget.existing?['agency'] as String? ?? '');
  late final opinion = TextEditingController(text: widget.existing?['opinion'] as String? ?? '');
  late String kind = widget.existing?['kind'] as String? ?? 'general';
  late String? judgement = widget.existing?['judgement'] as String?;
  final values = <String, TextEditingController>{};
  bool busy = false;

  @override
  void initState() {
    super.initState();
    for (final item in (widget.meta['items'] as List).cast<Map>()) {
      values['${item['code']}'] = TextEditingController();
    }
    for (final item in ((widget.existing?['items'] as List?) ?? const []).cast<Map>()) {
      values['${item['code']}']?.text = '${item['value'] ?? ''}';
    }
  }

  @override
  void dispose() {
    for (final controller in [date, agency, opinion, ...values.values]) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> save() async {
    final body = {
      'examDate': date.text.trim(),
      'kind': kind,
      'judgement': judgement,
      'agency': agency.text.trim(),
      'opinion': opinion.text.trim(),
      'items': [
        for (final entry in values.entries)
          if (entry.value.text.trim().isNotEmpty) {'code': entry.key, 'value': entry.value.text.trim()},
      ],
      if (widget.existing == null) 'fileIds': widget.fileIds,
    };
    setState(() => busy = true);
    final api = context.read<AppSession>().api;
    final ok = await attempt(context, () => widget.existing == null ? api.post('/care/checkups', body) : api.put('/care/checkups/${widget.existing!['id']}', body));
    if (!mounted) return;
    if (ok) {
      Navigator.pop(context, true);
    } else {
      setState(() => busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final items = (widget.meta['items'] as List).cast<Map>();
    final groups = <String, List<Map>>{};
    for (final item in items) {
      (groups['${item['group']}'] ??= []).add(item);
    }
    final kinds = (widget.meta['kinds'] as Map).cast<String, Object?>();
    final judgements = (widget.meta['judgements'] as Map).cast<String, Object?>();
    return AlertDialog(
      title: Text(widget.existing == null ? '건강검진 기록 추가' : '건강검진 기록 수정'),
      content: SizedBox(
        width: 480,
        child: SingleChildScrollView(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            if (widget.fileName != null)
              Padding(
                padding: const EdgeInsets.only(bottom: 10),
                child: Row(children: [
                  Icon(Icons.attach_file, size: 18, color: context.cs.primary),
                  const SizedBox(width: 6),
                  Expanded(child: Text('올린 결과지: ${widget.fileName} — 수치는 비워 두고 저장해도 됩니다.', style: const TextStyle(fontSize: 12.5))),
                ]),
              ),
            LabeledField(label: '검진일 (YYYY-MM-DD)', controller: date, hint: '예: 2026-05-20'),
            const SizedBox(height: 4),
            Wrap(spacing: 6, runSpacing: 6, children: [
              for (final entry in kinds.entries) ChoiceChip(label: Text('${entry.value}'), selected: kind == entry.key, onSelected: (_) => setState(() => kind = entry.key)),
            ]),
            const SizedBox(height: 10),
            const Text('종합판정(결과지에 적힌 대로)', style: TextStyle(fontSize: 12.5, fontWeight: FontWeight.w600)),
            const SizedBox(height: 6),
            Wrap(spacing: 6, runSpacing: 6, children: [
              ChoiceChip(label: const Text('모름'), selected: judgement == null, onSelected: (_) => setState(() => judgement = null)),
              for (final entry in judgements.entries)
                ChoiceChip(label: Text('${entry.value}'), selected: judgement == entry.key, onSelected: (_) => setState(() => judgement = entry.key)),
            ]),
            const SizedBox(height: 10),
            LabeledField(label: '검진기관', controller: agency, maxLength: 80),
            for (final group in groups.entries) ...[
              const SizedBox(height: 8),
              Text(group.key, style: TextStyle(fontWeight: FontWeight.w700, color: context.cs.primary)),
              const SizedBox(height: 4),
              Wrap(spacing: 10, children: [
                for (final item in group.value)
                  SizedBox(
                    width: 140,
                    child: LabeledField(
                      label: '${item['name']}${item['unit'] == null ? '' : ' (${item['unit']})'}',
                      controller: values['${item['code']}']!,
                      hint: item['code'] == 'urine_protein' ? '음성/약양성/양성' : null,
                    ),
                  ),
              ]),
            ],
            LabeledField(label: '의사 소견(선택)', controller: opinion, maxLength: 2000, maxLines: 3),
          ]),
        ),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('취소')),
        FilledButton(onPressed: busy ? null : save, child: const Text('저장')),
      ],
    );
  }
}

/// 검진 수치 추이(작은 그래프 여러 개): 판정이 있는 항목 중 2회 이상 기록된 것.
/// 점 색 = 그 회차의 판정(정상 · 경계 · 질환의심), 선은 중립색.
class _CheckupTrends extends StatelessWidget {
  const _CheckupTrends({required this.items, required this.trends});
  final List<Map> items;
  final Map trends;

  @override
  Widget build(BuildContext context) {
    final charted = [
      for (final item in items)
        if (item['flag'] != null && ((trends[item['code']] as List?) ?? const []).length >= 2) item,
    ];
    if (charted.isEmpty) return const SizedBox.shrink();
    final ink = context.gp.secondaryText;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const SizedBox(height: 14),
      const Text('검사 수치 추이', style: TextStyle(fontWeight: FontWeight.w600)),
      const SizedBox(height: 4),
      Wrap(spacing: 12, children: [
        for (final flag in const ['normalA', 'normalB', 'suspect'])
          Row(mainAxisSize: MainAxisSize.min, children: [
            Container(width: 8, height: 8, decoration: BoxDecoration(color: statusColor(flag), shape: BoxShape.circle)),
            const SizedBox(width: 4),
            Text(flagLabel(flag), style: TextStyle(fontSize: 12, color: ink)),
          ]),
      ]),
      const SizedBox(height: 8),
      LayoutBuilder(builder: (context, constraints) {
        final columns = constraints.maxWidth >= 400 ? 2 : 1;
        final width = (constraints.maxWidth - (columns - 1) * 12) / columns;
        return Wrap(spacing: 12, runSpacing: 14, children: [
          for (final item in charted)
            SizedBox(
              width: width,
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text('${item['name']}${item['unit'] == null ? '' : ' (${item['unit']})'}', style: TextStyle(fontSize: 12.5, color: ink)),
                const SizedBox(height: 4),
                TimeChart(
                  height: 96,
                  unit: '${item['unit'] ?? ''}',
                  series: [
                    ChartSeries('${item['name']}', [
                      for (final point in (trends[item['code']] as List).cast<Map>())
                        ChartPoint(DateTime.parse('${point['date']}'), (point['value'] as num).toDouble(),
                            color: point['flag'] == null ? null : statusColor('${point['flag']}'), note: point['flag'] == null ? null : flagLabel('${point['flag']}')),
                    ]),
                  ],
                ),
              ]),
            ),
        ]);
      }),
    ]);
  }
}

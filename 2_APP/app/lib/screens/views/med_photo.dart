// 복약 사진: 먹을 약을 찍으면 바로 저장하고, 고른 복용 시각을 '먹음'으로 체크한다.
// 사진은 긴 변 1280px JPEG로 줄여 서버(data/files/<user>/med-<id>)에 본인만 볼 수 있게 저장.
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:image/image.dart' as img;
import 'package:image_picker/image_picker.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';

class MedPhotoSection extends StatefulWidget {
  const MedPhotoSection({super.key, required this.doses, required this.onSaved});
  final List<Map> doses;
  final VoidCallback onSaved;

  @override
  State<MedPhotoSection> createState() => _MedPhotoSectionState();
}

class _MedPhotoSectionState extends State<MedPhotoSection> {
  List<Map> photos = const [];
  final thumbs = <String, Uint8List>{};
  bool busy = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final api = context.read<AppSession>().api;
    try {
      final list = ((await api.get('/care/med-photos') as Map)['photos'] as List).cast<Map>();
      for (final photo in list) {
        final id = '${photo['id']}';
        thumbs[id] ??= Uint8List.fromList(await api.getBytes('/care/med-photos/$id'));
      }
      if (mounted) setState(() => photos = list);
    } catch (_) {}
  }

  Future<void> _take(ImageSource source) async {
    final file = await ImagePicker().pickImage(source: source);
    if (file == null || !mounted) return;
    final raw = await file.readAsBytes();
    final decoded = img.decodeImage(raw);
    if (decoded == null) {
      if (mounted) toast(context, '사진을 열지 못했습니다.');
      return;
    }
    final longest = decoded.width > decoded.height ? decoded.width : decoded.height;
    final resized = longest > 1280
        ? img.copyResize(decoded, width: decoded.width >= decoded.height ? 1280 : null, height: decoded.height > decoded.width ? 1280 : null)
        : decoded;
    final jpg = Uint8List.fromList(img.encodeJpg(resized, quality: 80));
    if (!mounted) return;
    final picked = await _chooseDoses(jpg);
    if (picked == null || !mounted) return;
    setState(() => busy = true);
    final api = context.read<AppSession>().api;
    final ok = await attempt(context, () => api.uploadWith('/care/med-photos', jpg, 'image/jpeg', {
          'x-doses': Uri.encodeComponent(_json(picked.$1)),
          'x-note': Uri.encodeComponent(picked.$2),
        }));
    if (!mounted) return;
    setState(() => busy = false);
    if (ok) {
      toast(context, picked.$1.isEmpty ? '복약 사진을 저장했습니다.' : '사진을 저장하고 ${picked.$1.length}회 복용을 체크했습니다.');
      widget.onSaved();
      _load();
    }
  }

  String _json(List<Map> doses) => '[${doses.map((dose) => '{"medicationId":"${dose['medicationId']}","slot":"${dose['slot']}"}').join(',')}]';

  /// 사진 미리보기 + 체크할 복용 시각 고르기(시각이 지났고 아직 안 먹은 것은 미리 선택).
  Future<(List<Map>, String)?> _chooseDoses(Uint8List jpg) {
    final selected = <int>{
      for (final (index, dose) in widget.doses.indexed)
        if (dose['takenAt'] == null && dose['due'] == true) index,
    };
    final note = TextEditingController();
    return showDialog<(List<Map>, String)>(
      context: context,
      builder: (context) => StatefulBuilder(
        builder: (context, setLocal) => AlertDialog(
          title: const Text('복약 사진 저장'),
          content: SizedBox(
            width: 380,
            child: SingleChildScrollView(
              child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                ClipRRect(borderRadius: BorderRadius.circular(12), child: Image.memory(jpg, height: 200, fit: BoxFit.cover)),
                const SizedBox(height: 12),
                Text(widget.doses.isEmpty ? '오늘 등록된 복용 시각이 없어 사진만 저장합니다.' : '이 사진으로 체크할 복용', style: const TextStyle(fontWeight: FontWeight.w700)),
                for (final (index, dose) in widget.doses.indexed)
                  CheckboxListTile(
                    dense: true,
                    contentPadding: EdgeInsets.zero,
                    value: dose['takenAt'] != null || selected.contains(index),
                    onChanged: dose['takenAt'] != null ? null : (on) => setLocal(() => on == true ? selected.add(index) : selected.remove(index)),
                    title: Text('${dose['slot']}  ${dose['name']}'),
                    subtitle: dose['takenAt'] != null ? const Text('이미 체크함') : null,
                  ),
                const SizedBox(height: 8),
                TextField(controller: note, maxLength: 200, decoration: const InputDecoration(labelText: '메모 (선택)', border: OutlineInputBorder())),
              ]),
            ),
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context), child: const Text('취소')),
            FilledButton(
              onPressed: () => Navigator.pop(context, ([for (final index in selected) widget.doses[index]], note.text.trim())),
              child: const Text('저장하기'),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _open(Map photo) async {
    final id = '${photo['id']}';
    final api = context.read<AppSession>().api;
    final doses = (photo['doses'] as List).cast<Map>();
    final remove = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        contentPadding: const EdgeInsets.all(12),
        content: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          if (thumbs[id] != null) ClipRRect(borderRadius: BorderRadius.circular(12), child: Image.memory(thumbs[id]!, fit: BoxFit.contain)),
          const SizedBox(height: 10),
          Text('${clockTime(photo['createdAt'])} 저장${doses.isEmpty ? '' : ' · ${doses.map((dose) => '${dose['slot']} ${dose['name']}').join(', ')}'}'),
          if ('${photo['note'] ?? ''}'.isNotEmpty) Text('${photo['note']}', style: TextStyle(color: context.gp.secondaryText)),
        ]),
        actions: [
          TextButton(onPressed: () => Navigator.pop(context, true), child: Text('사진 지우기', style: TextStyle(color: context.gp.danger))),
          FilledButton(onPressed: () => Navigator.pop(context), child: const Text('닫기')),
        ],
      ),
    );
    if (remove == true && mounted && await attempt(context, () => api.delete('/care/med-photos/$id'))) {
      thumbs.remove(id);
      _load();
    }
  }

  @override
  Widget build(BuildContext context) {
    return Section(
      title: '사진으로 복약 체크',
      trailing: photos.isEmpty ? null : CountChip('오늘 ${photos.length}장'),
      children: [
        Text('먹을 약을 찍으면 바로 저장되고, 고른 복용 시각이 체크됩니다.', style: TextStyle(fontSize: 13, color: context.gp.secondaryText)),
        const SizedBox(height: 10),
        Row(children: [
          Expanded(
            child: FilledButton.icon(
              onPressed: busy ? null : () => _take(ImageSource.camera),
              icon: busy ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.photo_camera_outlined),
              label: const Text('약 사진 찍기'),
            ),
          ),
          const SizedBox(width: 8),
          TextButton.icon(onPressed: busy ? null : () => _take(ImageSource.gallery), icon: const Icon(Icons.photo_library_outlined, size: 18), label: const Text('앨범에서')),
        ]),
        if (photos.isNotEmpty) ...[
          const SizedBox(height: 12),
          SizedBox(
            height: 86,
            child: ListView.separated(
              scrollDirection: Axis.horizontal,
              itemCount: photos.length,
              separatorBuilder: (_, _) => const SizedBox(width: 8),
              itemBuilder: (context, index) {
                final photo = photos[index];
                final bytes = thumbs['${photo['id']}'];
                return InkWell(
                  borderRadius: BorderRadius.circular(10),
                  onTap: () => _open(photo),
                  child: Stack(children: [
                    ClipRRect(
                      borderRadius: BorderRadius.circular(10),
                      child: bytes == null
                          ? Container(width: 86, height: 86, color: context.gp.secondaryText.withValues(alpha: .1))
                          : Image.memory(bytes, width: 86, height: 86, fit: BoxFit.cover),
                    ),
                    Positioned(
                      left: 4,
                      bottom: 4,
                      child: Container(
                        padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
                        decoration: BoxDecoration(color: Colors.black54, borderRadius: BorderRadius.circular(6)),
                        child: Text(clockTime(photo['createdAt']), style: const TextStyle(color: Colors.white, fontSize: 11)),
                      ),
                    ),
                  ]),
                );
              },
            ),
          ),
        ],
      ],
    );
  }
}

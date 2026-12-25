import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../core/api.dart';
import '../core/config.dart';
import '../core/session.dart';
import '../core/theme.dart';

ApiClient apiOf(BuildContext context) => context.read<AppSession>().api;

void toast(BuildContext context, String message) {
  final messenger = ScaffoldMessenger.maybeOf(context);
  messenger?.hideCurrentSnackBar();
  messenger?.showSnackBar(SnackBar(content: Text(message)));
}

/// 오류는 서버 메시지 그대로 안내한다.
Future<T?> guard<T>(BuildContext context, Future<T> Function() action) async {
  try {
    return await action();
  } on ApiException catch (error) {
    if (context.mounted) toast(context, error.message);
  } catch (error) {
    if (context.mounted) toast(context, '$error');
  }
  return null;
}

/// 넓은 화면(웹·태블릿)에서는 가운데 정렬된 폭으로.
class ContentWidth extends StatelessWidget {
  const ContentWidth({super.key, required this.child, this.maxWidth = 760});
  final Widget child;
  final double maxWidth;

  @override
  Widget build(BuildContext context) => Align(
        alignment: Alignment.topCenter,
        child: ConstrainedBox(constraints: BoxConstraints(maxWidth: maxWidth), child: child),
      );
}

const _avatarColors = [
  Color(0xFFFF845E), Color(0xFF9AD164), Color(0xFF5CAFFA), Color(0xFFB694F9),
  Color(0xFFFF8AAC), Color(0xFF5BCBE3), Color(0xFFFEBB5B),
];

final Map<String, Uint8List> _dataUrlCache = {};

ImageProvider? imageFrom(String? url) {
  if (url == null || url.isEmpty) return null;
  if (url.startsWith('data:')) {
    final bytes = _dataUrlCache.putIfAbsent(url, () {
      final comma = url.indexOf(',');
      return base64Decode(url.substring(comma + 1));
    });
    return MemoryImage(bytes);
  }
  if (url.startsWith('http')) return NetworkImage(url);
  if (url.startsWith('/')) return NetworkImage('${AppConfig.baseUrl}$url');
  return null;
}

class Avatar extends StatelessWidget {
  const Avatar({super.key, required this.name, this.url, this.size = 48, this.icon});
  final String name;
  final String? url;
  final double size;
  final IconData? icon;

  @override
  Widget build(BuildContext context) {
    final image = imageFrom(url);
    final trimmed = name.trim();
    final color = icon != null ? context.cs.primary : _avatarColors[trimmed.hashCode.abs() % _avatarColors.length];
    return CircleAvatar(
      radius: size / 2,
      backgroundColor: color,
      backgroundImage: image,
      child: image != null
          ? null
          : icon != null
              ? Icon(icon, color: Colors.white, size: size * .5)
              : Text(
                  trimmed.isEmpty ? '?' : trimmed.characters.first,
                  style: TextStyle(color: Colors.white, fontSize: size * .4, fontWeight: FontWeight.w600),
                ),
    );
  }
}

/// 설정 화면처럼 제목 + 카드 묶음.
class Section extends StatelessWidget {
  const Section({super.key, required this.title, required this.children, this.trailing, this.padding = true});
  final String title;
  final List<Widget> children;
  final Widget? trailing;
  final bool padding;

  @override
  Widget build(BuildContext context) {
    // 휴대폰(760px 이하): 가장자리 여백을 줄여 내용 폭을 넓힌다.
    final narrow = MediaQuery.sizeOf(context).width <= 760;
    return Padding(
      padding: EdgeInsets.fromLTRB(narrow ? 12 : 16, narrow ? 14 : 16, narrow ? 12 : 16, 0),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.only(left: 4, bottom: 8),
            child: Row(children: [
              Expanded(
                child: Text(title, style: TextStyle(fontSize: 16, fontWeight: FontWeight.w600, color: context.cs.onSurface)),
              ),
              ?trailing,
            ]),
          ),
          Card(
            clipBehavior: Clip.antiAlias,
            child: Padding(
              padding: padding ? EdgeInsets.all(narrow ? 14 : 16) : EdgeInsets.zero,
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: children),
            ),
          ),
        ],
      ),
    );
  }
}

class EmptyHint extends StatelessWidget {
  const EmptyHint(this.text, {super.key, this.icon = Icons.inbox_outlined, this.actionLabel, this.onAction});
  final String text;
  final IconData icon;

  /// 빈 화면의 주 행동(파란 채움 버튼 1개). 행동으로 이끄는 동사로 쓴다(예: '첫 혈압 기록하기').
  final String? actionLabel;
  final VoidCallback? onAction;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.symmetric(vertical: 28, horizontal: 16),
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          Icon(icon, size: 36, color: context.gp.secondaryText),
          const SizedBox(height: 8),
          Text(text, textAlign: TextAlign.center, style: TextStyle(color: context.gp.secondaryText)),
          if (actionLabel != null) ...[
            const SizedBox(height: 14),
            FilledButton(onPressed: onAction, child: Text(actionLabel!)),
          ],
        ]),
      );
}

class Footnote extends StatelessWidget {
  const Footnote(this.text, {super.key, this.padding = const EdgeInsets.fromLTRB(20, 8, 20, 0)});
  final String text;
  final EdgeInsetsGeometry padding;

  @override
  Widget build(BuildContext context) => Padding(
        padding: padding,
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(Icons.info_outline, size: 16, color: context.gp.secondaryText),
          const SizedBox(width: 6),
          Expanded(child: Text(text, style: TextStyle(fontSize: 14, color: context.gp.secondaryText, height: 1.5))),
        ]),
      );
}

class StatusChip extends StatelessWidget {
  const StatusChip(this.label, {super.key, this.color});
  final String label;
  final Color? color;

  @override
  Widget build(BuildContext context) {
    final tint = color ?? context.cs.primary;
    return Container(
      padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 2),
      decoration: BoxDecoration(color: tint.withValues(alpha: .12), borderRadius: BorderRadius.circular(999)),
      child: Text(label, style: TextStyle(fontSize: 12, color: tint, fontWeight: FontWeight.w500)),
    );
  }
}

/// 서버에서 데이터를 받아 그리는 화면: 불러오는 중 · 오류(다시 시도) · 당겨서 새로고침.
class Loader<T> extends StatefulWidget {
  const Loader({super.key, required this.load, required this.builder, this.shrink = false});
  final Future<T> Function() load;

  /// 목록 안에 끼워 넣을 때: 내용 높이만큼만 차지하고 당겨서 새로고침을 붙이지 않는다.
  final bool shrink;
  final Widget Function(BuildContext context, T data, Future<void> Function() reload) builder;

  @override
  State<Loader<T>> createState() => LoaderState<T>();
}

class LoaderState<T> extends State<Loader<T>> {
  T? _data;
  Object? _error;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    reload();
  }

  Future<void> reload() async {
    setState(() => _loading = _data == null);
    try {
      final data = await widget.load();
      if (mounted) {
        setState(() {
          _data = data;
          _error = null;
          _loading = false;
        });
      }
    } catch (error) {
      if (mounted) {
        setState(() {
          _error = error;
          _loading = false;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return widget.shrink
          ? const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator()))
          : const Center(child: CircularProgressIndicator());
    }
    if (_data == null) {
      return Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          EmptyHint('$_error', icon: Icons.cloud_off_outlined),
          TextButton(onPressed: reload, child: const Text('다시 시도')),
        ]),
      );
    }
    if (widget.shrink) return widget.builder(context, _data as T, reload);
    return RefreshIndicator(onRefresh: reload, child: widget.builder(context, _data as T, reload));
  }
}

/// 사람 한 줄(관계·연락처·구성원 목록 공용).
class PersonTile extends StatelessWidget {
  const PersonTile({super.key, required this.name, this.avatar, this.subtitle, this.trailing, this.onTap});
  final String name;
  final String? avatar;
  final String? subtitle;
  final Widget? trailing;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) => ListTile(
        leading: Avatar(name: name, url: avatar, size: 42),
        title: Text(name, style: const TextStyle(fontWeight: FontWeight.w500)),
        subtitle: subtitle == null ? null : Text(subtitle!, style: TextStyle(color: context.gp.secondaryText)),
        trailing: trailing,
        onTap: onTap,
      );
}

Future<bool> confirm(BuildContext context, String title, String message, {String action = '확인', bool danger = false}) async {
  final result = await showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(
      title: Text(title),
      content: Text(message),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context, false), child: const Text('취소')),
        TextButton(
          onPressed: () => Navigator.pop(context, true),
          child: Text(action, style: TextStyle(color: danger ? context.gp.danger : null)),
        ),
      ],
    ),
  );
  return result ?? false;
}

/// guard와 같지만 성공 여부를 돌려준다(응답 본문이 없는 DELETE·204도 성공으로 본다).
Future<bool> attempt(BuildContext context, Future<void> Function() action) async {
  try {
    await action();
    return true;
  } on ApiException catch (error) {
    if (context.mounted) toast(context, error.message);
  } catch (error) {
    if (context.mounted) toast(context, '$error');
  }
  return false;
}

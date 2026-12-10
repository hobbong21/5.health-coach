import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/images.dart';
import '../../core/session.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';

const _audienceLabels = {'friends': '1촌 공개', 'extended': '2촌까지 공개', 'public': '공개'};
const _hopLabels = ['나', '1촌', '2촌'];

/// 소식(웹 mountFeed): 새 소식 쓰기 · 전체/1촌/2촌/내 글 · 좋아요 · 댓글 · 더 보기.
class FeedView extends StatefulWidget {
  const FeedView({super.key});

  @override
  State<FeedView> createState() => _FeedViewState();
}

class _FeedViewState extends State<FeedView> {
  static String filter = 'all';
  final content = TextEditingController();
  String audience = 'friends';
  String? image;
  List<Map> posts = [];
  String? nextCursor;
  bool loading = true;
  String? error;

  AppSession get session => context.read<AppSession>();

  @override
  void initState() {
    super.initState();
    loadPage(reset: true);
  }

  @override
  void dispose() {
    content.dispose();
    super.dispose();
  }

  Future<void> loadPage({required bool reset}) async {
    final query = {'filter': filter, 'limit': '20', if (!reset && nextCursor != null) 'cursor': nextCursor!};
    try {
      final page = await session.api.get('/posts/feed?${Uri(queryParameters: query).query}') as Map;
      if (!mounted) return;
      setState(() {
        final list = (page['posts'] as List).cast<Map>().map(Map.of).toList();
        posts = reset ? list : [...posts, ...list];
        nextCursor = page['nextCursor'] as String?;
        loading = false;
        error = null;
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

  Future<void> pickImage() async {
    final url = await guard(context, () => pickImageDataUrl(maxSide: 1024));
    if (url != null && mounted) setState(() => image = url);
  }

  Future<void> submit() async {
    if (content.text.trim().isEmpty) return;
    final ok = await attempt(context, () => session.api.post('/posts', {
          'content': content.text,
          'audience': audience,
          'imageUrl': ?image,
        }));
    if (!ok || !mounted) return;
    content.clear();
    setState(() => image = null);
    toast(context, '소식을 올렸습니다.');
    await loadPage(reset: true);
  }

  @override
  Widget build(BuildContext context) {
    return WorkspaceList(children: [
      Section(title: '새 소식', children: [
        TextField(
          controller: content,
          maxLength: 2000,
          minLines: 3,
          maxLines: 8,
          decoration: const InputDecoration(hintText: '무슨 소식을 나눌까요?', counterText: ''),
        ),
        if (image != null) ...[
          const SizedBox(height: 10),
          Row(children: [
            ClipRRect(borderRadius: BorderRadius.circular(8), child: Image(image: imageFrom(image)!, height: 120)),
            const SizedBox(width: 10),
            QuietButton('사진 빼기', onPressed: () => setState(() => image = null)),
          ]),
        ],
        const SizedBox(height: 10),
        Wrap(alignment: WrapAlignment.spaceBetween, crossAxisAlignment: WrapCrossAlignment.center, runSpacing: 8, children: [
          Row(mainAxisSize: MainAxisSize.min, children: [
            DropdownButton<String>(
              value: audience,
              underline: const SizedBox.shrink(),
              items: [for (final entry in _audienceLabels.entries) DropdownMenuItem(value: entry.key, child: Text(entry.value))],
              onChanged: (value) => setState(() => audience = value ?? audience),
            ),
            const SizedBox(width: 8),
            QuietButton('사진', icon: Icons.image_outlined, onPressed: pickImage),
          ]),
          SaveButton('올리기', onPressed: submit),
        ]),
        const SizedBox(height: 6),
        Text("소식은 관계 네트워크에서 인증된 1촌(필요하면 2촌)에게만 보입니다. '공개'도 현재는 2촌까지만 보입니다.",
            style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
      ]),
      PillTabs(
        items: const [('all', '전체'), ('friends', '1촌'), ('extended', '2촌'), ('self', '내 글')],
        selected: filter,
        onSelect: (value) {
          setState(() => filter = value);
          loadPage(reset: true);
        },
      ),
      if (loading) const Padding(padding: EdgeInsets.all(24), child: Center(child: CircularProgressIndicator())),
      if (error != null) EmptyHint(error!),
      if (!loading && error == null && posts.isEmpty)
        const EmptyHint('아직 소식이 없습니다. 관계 네트워크에서 친구를 인증하면 서로의 소식을 볼 수 있어요.', icon: Icons.article_outlined),
      for (final post in posts)
        _PostCard(
          key: ValueKey(post['id']),
          post: post,
          onDeleted: () => setState(() => posts.remove(post)),
        ),
      if (nextCursor != null)
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
          child: OutlinedButton(onPressed: () => loadPage(reset: false), child: const Text('더 보기')),
        ),
    ]);
  }
}

class _PostCard extends StatefulWidget {
  const _PostCard({super.key, required this.post, required this.onDeleted});
  final Map post;
  final VoidCallback onDeleted;

  @override
  State<_PostCard> createState() => _PostCardState();
}

class _PostCardState extends State<_PostCard> {
  List<Map>? comments;
  final comment = TextEditingController();

  Map get post => widget.post;
  AppSession get session => context.read<AppSession>();
  String get id => '${post['id']}';

  @override
  void dispose() {
    comment.dispose();
    super.dispose();
  }

  Future<void> reloadPost() async {
    final fresh = await session.api.get('/posts/$id') as Map;
    if (mounted) setState(() => post.addAll(fresh));
  }

  Future<void> like() async {
    if (await attempt(context, () => session.api.post('/posts/$id/like'))) await reloadPost();
  }

  Future<void> toggleComments() async {
    if (comments != null) {
      setState(() => comments = null);
      return;
    }
    final data = await guard(context, () => session.api.get('/posts/$id/comments'));
    if (data is List && mounted) setState(() => comments = data.cast<Map>());
  }

  Future<void> sendComment() async {
    if (comment.text.trim().isEmpty) return;
    if (!await attempt(context, () => session.api.post('/posts/$id/comments', {'content': comment.text}))) return;
    comment.clear();
    final data = await session.api.get('/posts/$id/comments');
    if (mounted) setState(() => comments = (data as List).cast<Map>());
    await reloadPost();
  }

  Future<void> remove() async {
    if (!await attempt(context, () => session.api.delete('/posts/$id'))) return;
    widget.onDeleted();
    if (mounted) toast(context, '소식을 삭제했습니다.');
  }

  @override
  Widget build(BuildContext context) {
    final author = post['author'] as Map?;
    final name = '${author?['name'] ?? '알 수 없음'}';
    final hop = (post['hop'] as num?)?.toInt();
    final liked = post['liked'] == true;
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 0),
      child: Card(
        child: Padding(
          padding: const EdgeInsets.all(14),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              Avatar(name: name, url: author?['avatar'] as String?, size: 38),
              const SizedBox(width: 10),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(name, style: const TextStyle(fontWeight: FontWeight.w600)),
                  Text('${dateTimeShort(post['createdAt'])} · ${_audienceLabels[post['audience']] ?? ''}',
                      style: TextStyle(fontSize: 12.5, color: context.gp.secondaryText)),
                ]),
              ),
              if (hop != null && hop < _hopLabels.length) CountChip(_hopLabels[hop]),
            ]),
            const SizedBox(height: 10),
            Text('${post['content'] ?? ''}', style: const TextStyle(fontSize: 15, height: 1.45)),
            if (imageFrom(post['imageUrl'] as String?) != null) ...[
              const SizedBox(height: 10),
              ClipRRect(borderRadius: BorderRadius.circular(10), child: Image(image: imageFrom(post['imageUrl'] as String?)!, fit: BoxFit.cover)),
            ],
            const SizedBox(height: 6),
            Wrap(spacing: 4, children: [
              TextButton.icon(
                style: TextButton.styleFrom(foregroundColor: liked ? context.gp.danger : context.gp.secondaryText),
                onPressed: like,
                icon: Icon(liked ? Icons.favorite : Icons.favorite_border, size: 18),
                label: Text('좋아요 ${post['likeCount'] ?? 0}'),
              ),
              TextButton(
                style: TextButton.styleFrom(foregroundColor: context.gp.secondaryText),
                onPressed: toggleComments,
                child: Text('댓글 ${post['commentCount'] ?? 0}'),
              ),
              if (post['isMine'] == true) QuietButton('삭제', danger: true, onPressed: remove),
            ]),
            if (comments != null) ...[
              const Divider(),
              if (comments!.isEmpty)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 8),
                  child: Text('첫 댓글을 남겨 보세요.', style: TextStyle(color: context.gp.secondaryText)),
                ),
              for (final item in comments!)
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 6),
                  child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                    Expanded(
                      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                        Text('${(item['user'] as Map?)?['name'] ?? ''}', style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 13.5)),
                        Text('${item['content'] ?? ''}'),
                      ]),
                    ),
                    Text(dateTimeShort(item['createdAt']), style: TextStyle(fontSize: 12, color: context.gp.secondaryText)),
                  ]),
                ),
              Row(children: [
                Expanded(
                  child: TextField(
                    controller: comment,
                    maxLength: 500,
                    onSubmitted: (_) => sendComment(),
                    decoration: const InputDecoration(hintText: '댓글 쓰기', isDense: true, counterText: ''),
                  ),
                ),
                const SizedBox(width: 8),
                SaveButton('등록', onPressed: sendComment),
              ]),
            ],
          ]),
        ),
      ),
    );
  }
}

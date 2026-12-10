import 'package:flutter/material.dart';
import 'package:provider/provider.dart';

import '../../core/format.dart';
import '../../core/theme.dart';
import '../../widgets/common.dart';
import '../../widgets/kit.dart';
import '../shell/messenger_controller.dart';

/// 저장 항목: 나에게 보내기 대화(웹 saved-list).
class SavedView extends StatelessWidget {
  const SavedView({super.key});

  @override
  Widget build(BuildContext context) {
    final chats = context.watch<MessengerController>();
    final saved = chats.conversations.where((chat) => chat['kind'] == 'self').toList();
    return WorkspaceList(children: [
      Section(title: '저장 항목', padding: false, children: [
        if (saved.isEmpty) const EmptyHint('저장한 항목이 없습니다.', icon: Icons.bookmark_border),
        for (final chat in saved)
          ListTile(
            leading: const Avatar(name: '', icon: Icons.bookmark_border, size: 42),
            title: Text(chatName(chat), style: const TextStyle(fontWeight: FontWeight.w600)),
            subtitle: Text('${chat['lastMessage'] ?? ''}', maxLines: 1, overflow: TextOverflow.ellipsis),
            trailing: Text('${webListTime(chat['lastMessageAt'])}  →', style: TextStyle(color: context.gp.secondaryText)),
            onTap: () => chats.selectChat('${chat['id']}'),
          ),
      ]),
    ]);
  }
}

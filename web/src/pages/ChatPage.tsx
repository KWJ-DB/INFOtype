import { useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { Chat, type ChatMessage } from '../components/Chat';
import { useToast } from '../components/ui';

/** 엄마와 채팅 (the student's side). */
export default function ChatPage() {
  const toast = useToast();
  const qc = useQueryClient();
  const load = useCallback(async (after?: string) => {
    const l = await get<ChatMessage[]>(`/api/chat${after ? `?after=${encodeURIComponent(after)}` : ''}`);
    void qc.setQueryData(['chat-unread'], { n: 0 });
    return l;
  }, [qc]);
  const send = useCallback((fd: FormData) => post<ChatMessage>('/api/chat', fd), []);
  return (
    <div className="page chat-page">
      <div className="page-head"><div><h1>엄마</h1></div></div>
      <Chat me="student" load={load} send={send} photoUrl={(id) => `/api/chat/photo/${id}`} onError={(m) => toast(m, 'error')} />
    </div>
  );
}

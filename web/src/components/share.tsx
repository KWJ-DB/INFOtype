import { useState } from 'react';
import { Copy, MessageCircle, Share2 } from 'lucide-react';
import { post } from '../lib/api';
import { useSession } from '../lib/session';
import { Dialog, Field, useAction, useToast } from './ui';

/**
 * Compose a notice and send it: system share sheet (KakaoTalk, 문자, 밴드 …),
 * clipboard, or the user's own KakaoTalk "나와의 채팅" to forward to family.
 */
export function ShareDialog({ title, initial, files, path, onClose }: { title: string; initial: string; files?: File[]; path?: string; onClose: () => void }) {
  const [text, setText] = useState(initial);
  const { me } = useSession();
  const toast = useToast();
  const run = useAction();
  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;
  const kakao = me.integrations.kakao?.connected;

  async function systemShare() {
    try {
      const data: ShareData = { title, text };
      if (files?.length && navigator.canShare?.({ files })) data.files = files;
      await navigator.share(data);
    } catch (error) {
      if ((error as Error).name !== 'AbortError') toast('공유하지 못했어요. 복사해서 보내 주세요.', 'error');
    }
  }

  return (
    <Dialog
      title="공지 보내기"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={async () => { await navigator.clipboard.writeText(text); toast('복사했어요.'); }}><Copy /> 복사</button>
          {kakao && <button className="btn" onClick={() => run(() => post('/api/integrations/kakao/send', { text, path: path ?? location.pathname }), '카카오톡 나와의 채팅으로 보냈어요.')}><MessageCircle /> 나에게 카톡</button>}
          {canShare && <button className="btn btn-primary" onClick={systemShare}><Share2 /> 공유</button>}
        </>
      }
    >
      <div className="stack">
        <Field label="보낼 내용" hint={`${text.length}/1000자`}>
          <textarea className="textarea" rows={10} value={text} onChange={(e) => setText(e.target.value.slice(0, 1000))} />
        </Field>
        <p className="tiny muted">
          {canShare ? '공유를 누르면 카카오톡, 메시지, 밴드 등 설치된 앱으로 바로 보낼 수 있어요.' : '이 브라우저는 공유 기능이 없어요. 복사해서 붙여 넣어 주세요.'}
          {kakao ? ' 나에게 카톡으로 받은 뒤 가족방에 전달할 수도 있어요.' : ' 설정에서 카카오톡을 연결하면 나와의 채팅으로도 보낼 수 있어요.'}
          {files?.length ? ` 사진 ${files.length}장도 함께 공유돼요.` : ''}
        </p>
      </div>
    </Dialog>
  );
}

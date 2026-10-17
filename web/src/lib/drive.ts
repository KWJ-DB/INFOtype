import { useQuery } from '@tanstack/react-query';
import { get, post } from './api';
import type { FileItem } from './types';

export type FileLinks = { project_id?: string | null; assessment_id?: string | null; kind?: string; folder?: string };

/** Is Google Drive linked? Uploads need it. */
export function useDriveStatus() {
  return useQuery({ queryKey: ['drive-status'], queryFn: () => get<{ connected: boolean; folderReady: boolean }>('/api/files/drive-status'), staleTime: 60_000 });
}

/** PUT the bytes straight to the Drive upload session (nothing goes through our server). */
function putToDrive(url: string, file: Blob, mime: string, onProgress?: (loaded: number, total: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url);
    xhr.setRequestHeader('Content-Type', mime);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(e.loaded, e.total);
    };
    xhr.onload = () => {
      if (xhr.status < 200 || xhr.status >= 300) return reject(new Error(`구글 드라이브가 파일을 받지 못했어요. (${xhr.status})`));
      try {
        const id = (JSON.parse(xhr.responseText) as { id?: string }).id;
        if (!id) throw new Error('missing id');
        resolve(id);
      } catch {
        reject(new Error('구글 드라이브의 응답을 읽지 못했어요. 파일이 올라갔는지 드라이브에서 확인해 주세요.'));
      }
    };
    xhr.onerror = () => reject(new Error('구글 드라이브로 보내지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.'));
    xhr.onabort = () => reject(new DOMException('aborted', 'AbortError'));
    xhr.send(file);
  });
}

/**
 * Upload a file or blob directly to the user's Google Drive and add it to INFOtype's list.
 * 1) ask the server for a Drive upload session  2) send the bytes to Drive  3) register the file.
 */
export async function uploadToDrive(file: Blob, name: string, links: FileLinks = {}, onProgress?: (percent: number) => void): Promise<FileItem> {
  const mime = file.type || 'application/octet-stream';
  const { uploadUrl } = await post<{ uploadUrl: string }>('/api/files/upload-session', { name, mime, size: file.size });
  const driveId = await putToDrive(uploadUrl, file, mime, (loaded, total) => onProgress?.(Math.round((loaded / Math.max(total, 1)) * 100)));
  return post<FileItem>('/api/files/complete', { drive_file_id: driveId, ...links });
}

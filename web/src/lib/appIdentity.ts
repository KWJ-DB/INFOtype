import { useEffect } from 'react';

/**
 * A page added to the home screen as its own app (학생 / 학부모): its name, icon and manifest replace the main site's
 * while it is open, so the phone keeps them apart.
 */
export function useAppIdentity(name: string, icon: string, manifest: string) {
  useEffect(() => {
    const head = document.head;
    const before = {
      title: document.title,
      icons: [...head.querySelectorAll<HTMLLinkElement>('link[rel="apple-touch-icon"]')].map((l) => l.cloneNode(true) as HTMLLinkElement),
      manifest: head.querySelector<HTMLLinkElement>('link[rel="manifest"]')?.getAttribute('href') ?? null,
      appTitle: head.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]')?.content ?? null,
    };
    document.title = name;
    head.querySelectorAll('link[rel="apple-touch-icon"]').forEach((l) => l.remove());
    const link = document.createElement('link');
    link.rel = 'apple-touch-icon'; link.href = icon;
    head.appendChild(link);
    let m = head.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!m) { m = document.createElement('link'); m.rel = 'manifest'; head.appendChild(m); }
    m.href = manifest;
    const t = head.querySelector<HTMLMetaElement>('meta[name="apple-mobile-web-app-title"]');
    if (t) t.content = name;
    return () => {
      document.title = before.title;
      link.remove();
      before.icons.forEach((l) => head.appendChild(l));
      if (before.manifest && m) m.href = before.manifest;
      if (t && before.appTitle) t.content = before.appTitle;
    };
  }, [name, icon, manifest]);
}

/** The student and parent apps are dark like the kiosk: black with the 그린램프 green. */
export function useDarkApp(kind: 'student' | 'parent') {
  useEffect(() => {
    const root = document.documentElement;
    const before = root.dataset.theme;
    root.dataset.theme = 'dark';
    root.dataset.app = kind;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const color = meta?.content;
    if (meta) meta.content = '#000000';
    return () => { if (before) root.dataset.theme = before; else delete root.dataset.theme; delete root.dataset.app; if (meta && color) meta.content = color; };
  }, [kind]);
}

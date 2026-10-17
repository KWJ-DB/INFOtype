import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

/** Interactive 3D preview of an STL file (drag to orbit, pinch/scroll to zoom). */
export default function StlViewer({ url }: { url: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let disposed = false;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    el.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 100000);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x8890a0, 1.4));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(1, 1.2, 1.5);
    scene.add(key);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;

    const resize = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    let frame = 0;
    const loop = () => {
      frame = requestAnimationFrame(loop);
      controls.update();
      renderer.render(scene, camera);
    };

    fetch(url, { credentials: 'same-origin' })
      .then((r) => {
        if (!r.ok) throw new Error('파일을 불러오지 못했어요.');
        return r.arrayBuffer();
      })
      .then((buf) => {
        if (disposed) return;
        const geometry = new STLLoader().parse(buf);
        geometry.computeVertexNormals();
        geometry.center();
        geometry.computeBoundingBox();
        const size = new THREE.Vector3();
        geometry.boundingBox!.getSize(size);
        const mesh = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color: 0x5b8def, metalness: 0.1, roughness: 0.55 }));
        mesh.rotation.x = -Math.PI / 2;
        scene.add(mesh);
        const grid = new THREE.GridHelper(Math.max(size.x, size.y) * 2, 20, 0x9aa0a9, 0xd9dde3);
        grid.position.y = -size.z / 2;
        scene.add(grid);
        const radius = Math.max(size.x, size.y, size.z);
        camera.position.set(radius * 1.2, radius * 0.9, radius * 1.4);
        controls.target.set(0, 0, 0);
        setInfo(`${size.x.toFixed(1)} × ${size.y.toFixed(1)} × ${size.z.toFixed(1)} (단위: 파일 기준, 보통 mm) · 삼각형 ${(geometry.attributes.position.count / 3).toLocaleString()}개`);
        loop();
      })
      .catch((e) => setError((e as Error).message || 'STL 파일을 읽지 못했어요.'));

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      ro.disconnect();
      controls.dispose();
      renderer.dispose();
      el.innerHTML = '';
    };
  }, [url]);

  return (
    <div style={{ width: '100%' }}>
      {error ? <div className="empty"><strong>{error}</strong></div> : <div ref={host} className="stl" />}
      {info && <p className="tiny muted" style={{ padding: '8px 12px' }}>{info}</p>}
    </div>
  );
}

import { useEffect, useRef } from 'react';
import { Scenes } from './Scenes';
import { mountFilm } from './film';

/** The cinematic landing page: a 1500vh scroll track driving a fixed 3D stage. */
export default function Landing() {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const film = mountFilm(root, { bloom: 0.9, autoplay: /[?&]autoplay\b/.test(location.search) });
    return () => film.dispose();
  }, []);

  return (
    <div ref={rootRef} style={{ position: 'relative', background: '#050706', color: '#F4F7F4', fontFamily: "'Geist', system-ui, sans-serif" }}>
      <Scenes />
    </div>
  );
}

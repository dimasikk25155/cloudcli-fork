import { useEffect, useRef, useState } from 'react';

import { backgroundLayerClass } from './backgroundLayer';

/**
 * Живые обои темы: ролик во весь экран под интерфейсом.
 * Если роликов несколько, один не крутится сам — по `ended` вызывается
 * `onEnded`, и хозяин ставит следующий. Один ролик без колбэка — обычный loop.
 *
 * Отличие от фото-фона (`theme-photo-bg`) не в красоте, а в цене. Лендинг
 * листают секунды, а в агентской системе сидят часами — поэтому ролик здесь
 * обязан быть дешевле, чем на сайте, и обязан замолкать, когда его не смотрят:
 *
 *   — пауза, как только окно ушло в фон (`visibilitychange`) — иначе ноутбук
 *     греет вентилятор ради картинки, которую никто не видит;
 *   — `prefers-reduced-motion` останавливает ролик совсем: остаётся постер,
 *     то есть ровно тот же кадр, только неподвижный;
 *   — постер лежит ПОД видео и проявляется мгновенно, поэтому фон не мигает
 *     чёрным, пока ролик грузится, и остаётся на месте, если тот не запустился.
 *
 * Скрим у ролика свой (`.theme-video-scrim`), слабее фото-скрима: уголь и
 * огонь уже чёрные, а фото-плёнка 72% гасила искры в тень. Текст держат
 * сами панели, не эта вуаль.
 *
 * ЧЕГО ЗДЕСЬ НЕ ДЕЛАТЬ — купленная грабля 22.08.2026. Первая версия экономила
 * кадрами: ролик кодировался в 15 fps и проигрывался на 0.75, то есть 11 новых
 * кадров в секунду. Расчёт был «на медленной туманности разницы не видно» —
 * и он оказался неверным: рывки видно сразу, владелец заметил их первым же
 * взглядом. Частоту кадров фона резать нельзя: дёргающийся фон читается как
 * тормозящее приложение, и никакая экономия батареи этого не окупает.
 * Экономить можно разрешением, битрейтом и паузой в фоне — но не плавностью.
 */
const TALL_QUERY = '(orientation: portrait) and (max-width: 900px)';

export default function ThemeVideoBackground({
  src,
  poster,
  tallSrc = null,
  tallPoster = null,
  rate = 1,
  onEnded,
  contained = false,
}: {
  src: string;
  poster: string;
  tallSrc?: string | null;
  tallPoster?: string | null;
  rate?: number;
  onEnded?: () => void;
  contained?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const endedOnceRef = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [useTall, setUseTall] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
    return Boolean(tallSrc) && window.matchMedia(TALL_QUERY).matches;
  });

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia(TALL_QUERY);
    const sync = () => setUseTall(Boolean(tallSrc) && query.matches);
    sync();
    if (typeof query.addEventListener === 'function') {
      query.addEventListener('change', sync);
      return () => query.removeEventListener('change', sync);
    }
    query.addListener(sync);
    return () => query.removeListener(sync);
  }, [tallSrc]);

  const activeSrc = useTall && tallSrc ? tallSrc : src;
  const activePoster = useTall && tallPoster ? tallPoster : poster;

  useEffect(() => {
    setPlaying(false);
    endedOnceRef.current = false;
    const video = videoRef.current;
    if (!video) return undefined;

    // Системная настройка «убрать анимации» сильнее любой темы: ролик не
    // грузим вовсе, постер уже нарисован.
    const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (motionQuery.matches) return undefined;

    video.playbackRate = rate;

    // play() возвращает промис, который Safari умеет отклонять. Отказ — не
    // ошибка: постер остаётся на экране, интерфейс не замечает разницы.
    // `has-live-wallpaper` на <html> снимает backdrop-filter с панелей темы:
    // блюр поверх движущегося кадра пересчитывается 24 раза в секунду и стоит
    // дороже самого видео. Класс живёт ровно столько, сколько играет ролик, —
    // встало видео, вернулось стекло.
    const mark = (on: boolean) => {
      document.documentElement.classList.toggle('has-live-wallpaper', on);
    };

    const start = () => {
      video.play().then(
        () => { setPlaying(true); mark(true); },
        () => { setPlaying(false); mark(false); },
      );
    };

    const onVisibility = () => {
      if (document.hidden) {
        video.pause();
        mark(false);
      } else {
        start();
      }
    };

    start();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      video.pause();
      mark(false);
    };
  }, [activeSrc, rate]);

  return (
    <div aria-hidden="true" className={backgroundLayerClass(contained)}>
      <div className="theme-photo-bg theme-photo-bg--static" style={{ backgroundImage: `url(${activePoster})` }} />
      <video
        key={activeSrc}
        ref={videoRef}
        className="theme-video-bg"
        style={{ opacity: playing ? 1 : 0 }}
        src={activeSrc}
        poster={activePoster}
        muted
        loop={!onEnded}
        playsInline
        preload="auto"
        tabIndex={-1}
        disablePictureInPicture
        disableRemotePlayback
        onEnded={() => {
          if (!onEnded || endedOnceRef.current) return;
          endedOnceRef.current = true;
          onEnded();
        }}
      />
      <div className="theme-video-scrim" />
    </div>
  );
}

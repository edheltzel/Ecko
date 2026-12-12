const relay = document.querySelector<HTMLElement>('.relay');
const speaker = relay?.querySelector('.speaker');
const template = relay?.querySelector('template');
const toggle = template?.content.querySelector('button');
const params = new URLSearchParams(location.search);

if (speaker && template && toggle && params.get('still') !== '1') {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const fixed = params.has('t');
  const milliseconds = Number(params.get('t')) * 1000;
  const duration = 3600;
  const frame = Number.isFinite(milliseconds) ? Math.max(0, milliseconds) : 0;
  const animations: Animation[] = [];
  const pulse = (part: Element, keyframes: Keyframe[], delay = 0) => {
    const animation = part.animate(keyframes, { duration, delay, iterations: Infinity });
    animation.pause();
    animations.push(animation);
  };

  const scan = speaker.querySelector('.scan');
  if (scan) pulse(scan, [{ strokeDashoffset: '.18' }, { strokeDashoffset: '-1' }]);
  speaker.querySelectorAll('.ripple').forEach((ring, index) => {
    pulse(
      ring,
      [
        { opacity: 0.28 },
        { opacity: 1, offset: 0.24 },
        { opacity: 0.34, offset: 0.39 },
        { opacity: 0.9, offset: 0.54 },
        { opacity: 0.28, offset: 0.76 },
        { opacity: 0.28 },
      ],
      index * 115,
    );
  });
  const levels = [2, 5, 10, 7, 4, 8, 12, 6, 8, 4, 2, 2];
  speaker.querySelectorAll('.meter').forEach((light, index) => {
    pulse(
      light,
      levels.map((level) => ({ opacity: index < level ? 1 : 0.23 })),
    );
  });

  let visible = true;
  let paused = false;
  const update = () => {
    if (fixed || reduced.matches) toggle.remove();
    else if (!toggle.isConnected) template.after(toggle);
    for (const animation of animations) {
      if (fixed) {
        animation.pause();
        animation.currentTime = frame;
      } else if (reduced.matches) animation.cancel();
      else if (visible && !document.hidden && !paused) animation.play();
      else animation.pause();
    }
  };

  toggle.addEventListener('click', () => {
    paused = !paused;
    toggle.toggleAttribute('data-paused', paused);
    toggle.setAttribute('aria-label', paused ? 'Resume illustration' : 'Pause illustration');
    update();
  });
  reduced.addEventListener('change', update);
  document.addEventListener('visibilitychange', update);
  if (typeof IntersectionObserver === 'function') {
    visible = false;
    new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1].isIntersecting;
      update();
    }).observe(speaker);
  }
  update();
}

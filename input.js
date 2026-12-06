// The stick is attached to the canvas. Panel touches therefore stay with their controls.
export function bindFloatingStick({ camera, controls, canvas, onInput }) {
  const element = document.querySelector('#joystick');
  const knob = element.firstElementChild;
  const pointers = new Map();
  const vector = camera.position.clone();
  const right = vector.clone();
  const up = vector.clone();
  let activeId = null;
  let origin = null;
  let x = 0, y = 0, frame = 0, previousTime = 0;
  let touchPair = null;
  const radius = 35, deadZone = 6;
  controls.enableDamping = false;
  controls.minPolarAngle = .007;
  controls.maxPolarAngle = Math.PI - .007;

  function stopStick() {
    cancelAnimationFrame(frame);
    frame = 0;
    previousTime = 0;
    activeId = null;
    origin = null;
    x = y = 0;
    element.classList.remove('engaged');
    knob.style.transform = 'translate(0,0)';
  }

  function orbit(time) {
    frame = 0;
    if (activeId === null || (!x && !y)) return;
    const delta = previousTime ? Math.min((time - previousTime) * .001, .09) : 1 / 60;
    previousTime = time;
    vector.subVectors(camera.position, controls.target);
    const distance = Math.max(.01, vector.length());
    const theta = Math.atan2(vector.x, vector.z) + x * 1.75 * delta;
    const current = Math.acos(Math.max(-1, Math.min(1, vector.y / distance)));
    // Keep eye level above the surface while allowing low-angle views of a higher target.
    const lowest = Math.acos(Math.max(-1, Math.min(1, (1.62 - controls.target.y) / distance)));
    const phi = Math.min(Math.max(controls.minPolarAngle, lowest), Math.max(controls.minPolarAngle, current + y * 1.16 * delta));
    vector.setFromSphericalCoords(distance, phi, theta);
    camera.position.copy(controls.target).add(vector);
    controls.update();
    onInput();
    frame = requestAnimationFrame(orbit);
  }

  function moveStick(point) {
    const dx = point.x - origin.x, dy = point.y - origin.y;
    const length = Math.hypot(dx, dy);
    const scale = length ? Math.min(length, radius) / length : 0;
    knob.style.transform = 'translate(' + dx * scale + 'px,' + dy * scale + 'px)';
    const gain = Math.pow(Math.max(0, (Math.min(radius, length) - deadZone) / (radius - deadZone)), 1.4);
    x = length ? dx / length * gain : 0;
    y = length ? dy / length * gain : 0;
    if ((x || y) && !frame) {
      previousTime = 0;
      frame = requestAnimationFrame(orbit);
    }
  }

  function pair() {
    const [a, b] = pointers.values();
    return { x:(a.x+b.x)/2, y:(a.y+b.y)/2, distance:Math.max(1, Math.hypot(a.x-b.x,a.y-b.y)) };
  }

  function movePair() {
    const next = pair();
    if (!touchPair) { touchPair = next; return; }
    vector.subVectors(camera.position, controls.target);
    const oldDistance = vector.length();
    const distance = Math.max(controls.minDistance, Math.min(controls.maxDistance, oldDistance * touchPair.distance / next.distance));
    const metresPerPixel = 2 * oldDistance * Math.tan(camera.fov * Math.PI / 360) / canvas.clientHeight;
    right.setFromMatrixColumn(camera.matrixWorld, 0);
    up.setFromMatrixColumn(camera.matrixWorld, 1);
    controls.target.addScaledVector(right, (touchPair.x - next.x) * metresPerPixel);
    controls.target.addScaledVector(up, (next.y - touchPair.y) * metresPerPixel);
    camera.position.copy(controls.target).add(vector.setLength(distance));
    if (camera.position.y < 1.62) {
      controls.target.y += 1.62 - camera.position.y;
      camera.position.y = 1.62;
    }
    touchPair = next;
    controls.update();
    onInput();
  }

  function consume(e) {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  function down(e) {
    if (e.pointerType !== 'touch' && e.button !== 0) return;
    consume(e);
    const point = {x:e.clientX, y:e.clientY};
    const fresh = pointers.size === 0;
    pointers.set(e.pointerId, point);
    canvas.setPointerCapture(e.pointerId);
    onInput();
    if (fresh) {
      activeId = e.pointerId;
      origin = point;
      element.style.left = point.x + 'px';
      element.style.top = point.y + 'px';
      element.classList.add('engaged');
    } else {
      stopStick();
      touchPair = pointers.size === 2 ? pair() : null;
    }
  }
  function move(e) {
    if (!pointers.has(e.pointerId)) return;
    consume(e);
    const point = {x:e.clientX, y:e.clientY};
    pointers.set(e.pointerId, point);
    if (pointers.size === 2) movePair();
    else if (e.pointerId === activeId) moveStick(point);
  }
  function end(e) {
    if (!pointers.has(e.pointerId)) return;
    consume(e);
    pointers.delete(e.pointerId);
    stopStick();
    touchPair = pointers.size === 2 ? pair() : null;
  }
  for (const [type, handler] of Object.entries({
    pointerdown:down, pointermove:move, pointerup:end, pointercancel:end, lostpointercapture:end,
  })) canvas.addEventListener(type, handler, {capture:true, passive:false});
  function cancel() {
    stopStick(); pointers.clear(); touchPair = null;
  }
  for (const panel of document.querySelectorAll('.lighting, .dock, .top-actions')) {
    panel.addEventListener('pointerdown', cancel);
  }
  window.addEventListener('blur',cancel);
  document.addEventListener('visibilitychange',()=>{ if(document.hidden) cancel(); });
}

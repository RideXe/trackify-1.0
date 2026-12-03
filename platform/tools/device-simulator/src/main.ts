import { request } from 'node:http';
import { connect } from 'node:net';
import { readFileSync } from 'node:fs';
import { routeFixes, type RoutePoint } from './route';
import {
  gt06LoginFrame,
  gt06PositionFrame,
  teltonikaLoginFrame,
  teltonikaPositionFrame,
} from './frames';

const mode = process.argv[2] ?? 'phone';
if (mode === 'route') {
  // npm start -- route stops.json  (stops: [{ "latitude": .., "longitude": .. }, ...])
  // Options by environment: SPEED_KMH, INTERVAL_S, GAP_AFTER_STOP, JUMP_AT_FIX, REALTIME=1.
  await driveRoute(process.argv[3]);
  process.exit(0);
}
const count = Number(process.argv[3] ?? 1);
if (!Number.isInteger(count) || count < 1 || count > 10_000)
  throw new Error('count must be 1..10000');

for (let index = 0; index < count; index += 1) {
  if (mode === 'phone') sendPhone(index);
  else if (mode === 'gt06') sendTracker(index, 5023, gt06LoginFrame, gt06PositionFrame);
  else if (mode === 'teltonika')
    sendTracker(index, 5027, teltonikaLoginFrame, teltonikaPositionFrame);
  else throw new Error('usage: npm start -- phone|gt06|teltonika [count] | route stops.json');
}

function sendPhone(index: number) {
  const endpoint = new URL(process.env.INGEST_URL ?? 'http://localhost:8082');
  endpoint.searchParams.set('id', uniqueId(index));
  endpoint.searchParams.set('lat', String(12.9716 + index / 1_000_000));
  endpoint.searchParams.set('lon', '77.5946');
  endpoint.searchParams.set('timestamp', String(Math.floor(Date.now() / 1000)));
  const req = request(endpoint, { method: 'POST' }, (response) => response.resume());
  req.on('error', (error) => console.error({ index, error }));
  req.end();
}

function sendTracker(
  index: number,
  defaultPort: number,
  loginFrame: (imei: string) => Buffer,
  positionFrame: (latitude: number, longitude: number) => Buffer,
) {
  const socket = connect(
    Number(process.env.TRACKER_PORT ?? defaultPort),
    process.env.TRACKER_HOST ?? 'localhost',
  );
  socket.once('connect', () => socket.write(loginFrame(uniqueId(index))));
  socket.once('data', () => socket.write(positionFrame(12.9716 + index / 1_000_000, 77.5946)));
  socket.on('data', () => socket.end());
  socket.on('error', (error) => console.error({ index, error }));
}

function uniqueId(index: number): string {
  const prefix = process.env.DEVICE_PREFIX ?? '35963210';
  return `${prefix}${String(index).padStart(15 - prefix.length, '0')}`;
}

/** Sends one phone's positions along a route, for checking college stop detection on dev. */
async function driveRoute(file: string | undefined) {
  if (!file) throw new Error('usage: npm start -- route stops.json');
  const stops = JSON.parse(readFileSync(file, 'utf8')) as RoutePoint[];
  const number = (name: string) => (process.env[name] ? Number(process.env[name]) : undefined);
  const realtime = process.env.REALTIME === '1';
  const fixes = routeFixes(stops, {
    speedKmh: number('SPEED_KMH'),
    intervalS: number('INTERVAL_S'),
    gapAfterStop: number('GAP_AFTER_STOP'),
    jumpAtFix: number('JUMP_AT_FIX'),
    // Not real time: the whole run is sent at once, ending now.
    startMs: realtime ? Date.now() : undefined,
  });
  const shift = realtime ? 0 : Date.now() - fixes.at(-1)!.fixTime;
  for (const fix of fixes) {
    if (realtime)
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, fix.fixTime - Date.now())));
    await new Promise<void>((resolve) => {
      const endpoint = new URL(process.env.INGEST_URL ?? 'http://localhost:8082');
      endpoint.searchParams.set('id', uniqueId(0));
      endpoint.searchParams.set('lat', String(fix.latitude));
      endpoint.searchParams.set('lon', String(fix.longitude));
      endpoint.searchParams.set('speed', String(fix.speedKmh / 1.852));
      endpoint.searchParams.set('timestamp', String(Math.floor((fix.fixTime + shift) / 1000)));
      const req = request(endpoint, { method: 'POST' }, (response) => {
        response.resume();
        resolve();
      });
      req.on('error', (error) => {
        console.error(error);
        resolve();
      });
      req.end();
    });
  }
  console.info(`sent ${fixes.length} positions along ${stops.length} stops`);
}

'use client';

import {
  Alert,
  Box,
  Button,
  Checkbox,
  CircularProgress,
  Container,
  FormControlLabel,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { Bell, BellRing, Bus, LogOut, Phone, UserX } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PointPicker } from '../point-picker';
import {
  busPosition,
  currentRun,
  shouldNotify,
  stopHeadline,
  timeOf,
  type LiveView,
  type MyRun,
} from './student-data';

/**
 * The student bus page (module `studentAccess`). Opened from a bus QR code (the token is after #,
 * so it never reaches server logs); the student signs in once with their USN and the last 4
 * digits of their phone, then adds the page to their home screen. It shows only their own bus,
 * only during their run times. See docs/industry-modules-plan.md, section 9.7.
 */

const API =
  process.env.NEXT_PUBLIC_STUDENT_API_URL ??
  process.env.NEXT_PUBLIC_API_URL ??
  'https://f128plufw8.execute-api.ap-south-1.amazonaws.com';
const TOKEN_KEY = 'trackify-student-token';
const BUS_KEY = 'trackify-student-bus';

interface Me {
  firstName: string;
  college?: string;
  officePhone?: string;
  arrivingSoonMin: number;
  runs: MyRun[];
  next?: MyRun;
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = localStorage.getItem(TOKEN_KEY);
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { 'x-student-token': token } : {}),
      ...init.headers,
    },
  });
  if (response.status === 204) return undefined as T;
  const body = (await response.json().catch(() => ({}))) as { message?: string };
  if (!response.ok)
    throw Object.assign(new Error(body.message ?? 'Something went wrong'), {
      status: response.status,
    });
  return body as T;
}

function beep() {
  try {
    const context = new AudioContext();
    const oscillator = context.createOscillator();
    oscillator.frequency.value = 880;
    oscillator.connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.6);
  } catch {
    // Sound is a bonus; vibration and the banner still show.
  }
  navigator.vibrate?.([300, 150, 300]);
}

export default function StudentBusPage() {
  const [busToken, setBusToken] = useState('');
  const [landing, setLanding] = useState<{ college?: string; bus?: string }>();
  const [me, setMe] = useState<Me>();
  const [needsSignIn, setNeedsSignIn] = useState(false);
  const [error, setError] = useState('');

  const loadMe = useCallback(async () => {
    if (!localStorage.getItem(TOKEN_KEY)) return setNeedsSignIn(true);
    try {
      setMe(await call<Me>('/p/me'));
      setNeedsSignIn(false);
    } catch (reason) {
      if ((reason as { status?: number }).status === 401) {
        localStorage.removeItem(TOKEN_KEY);
        setNeedsSignIn(true);
      } else setError(reason instanceof Error ? reason.message : 'Unavailable');
    }
  }, []);

  useEffect(() => {
    const fromHash = location.hash.slice(1).replace(/[^\w-]/g, '');
    const token = fromHash || localStorage.getItem(BUS_KEY) || '';
    if (fromHash) localStorage.setItem(BUS_KEY, fromHash);
    setBusToken(token);
    if (token)
      void call<{ college?: string; bus?: string }>(`/p/bus/${token}`)
        .then(setLanding)
        .catch(() => undefined);
    void loadMe();
  }, [loadMe]);

  return (
    <Box sx={{ minHeight: '100vh', bgcolor: '#F5F7FB', py: 3 }}>
      <Container maxWidth="sm">
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 2 }}>
          <Bus size={22} color="#155EEF" />
          <Typography sx={{ fontWeight: 800 }}>
            {me?.college ?? landing?.college ?? 'Bus tracker'}
          </Typography>
        </Stack>
        {error && <Alert severity="error">{error}</Alert>}
        {needsSignIn ? (
          <SignIn busToken={busToken} landing={landing} onDone={() => void loadMe()} />
        ) : me ? (
          <MyBus me={me} onChanged={() => void loadMe()} />
        ) : (
          !error && <CircularProgress />
        )}
      </Container>
    </Box>
  );
}

function SignIn({
  busToken,
  landing,
  onDone,
}: {
  busToken: string;
  landing?: { college?: string; bus?: string };
  onDone: () => void;
}) {
  const [usn, setUsn] = useState('');
  const [digits, setDigits] = useState('');
  const [consent, setConsent] = useState<{ firstName: string } | undefined>();
  const [agreed, setAgreed] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(withConsent = false) {
    setBusy(true);
    setError('');
    try {
      const result = await call<{ token?: string; needsConsent?: boolean; firstName?: string }>(
        `/p/bus/${busToken}/verify`,
        {
          method: 'POST',
          body: JSON.stringify({ usn, digits, ...(withConsent && { consent: true }) }),
        },
      );
      if (result.needsConsent) setConsent({ firstName: result.firstName ?? '' });
      else if (result.token) {
        localStorage.setItem(TOKEN_KEY, result.token);
        onDone();
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not sign in');
    } finally {
      setBusy(false);
    }
  }

  if (!busToken)
    return (
      <Alert severity="info">
        Scan the QR code inside your bus or on the notice board, or open the link the college
        shared.
      </Alert>
    );

  if (consent)
    return (
      <Paper sx={{ p: 3 }}>
        <Typography variant="h6">Hi {consent.firstName}</Typography>
        <Typography sx={{ mt: 1 }}>
          This page shows your college bus and its arrival time at your stop. To do that, your
          college shares your name, route and stop with Trackify. The bus is shown only during your
          run times. Your data is deleted when you leave the route.
        </Typography>
        <FormControlLabel
          control={<Checkbox checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />}
          label="I agree to receive bus updates on this page"
          sx={{ mt: 1 }}
        />
        {error && <Alert severity="error">{error}</Alert>}
        <Button
          disabled={!agreed || busy}
          fullWidth
          onClick={() => void submit(true)}
          sx={{ mt: 2 }}
          variant="contained"
        >
          Continue
        </Button>
      </Paper>
    );

  return (
    <Paper sx={{ p: 3 }}>
      <Typography variant="h6">
        {landing?.bus ? `${landing.bus} · see your bus live` : 'See your bus live'}
      </Typography>
      <Typography color="text.secondary" sx={{ mt: 0.5 }}>
        Once only: enter your USN and the last 4 digits of your phone number.
      </Typography>
      <Stack spacing={2} sx={{ mt: 2 }}>
        <TextField
          autoCapitalize="characters"
          label="USN"
          onChange={(e) => setUsn(e.target.value)}
          value={usn}
        />
        <TextField
          label="Last 4 digits of your phone"
          onChange={(e) => setDigits(e.target.value.replace(/\D/g, '').slice(0, 4))}
          slotProps={{ htmlInput: { inputMode: 'numeric' } }}
          value={digits}
        />
        {error && <Alert severity="error">{error}</Alert>}
        <Button
          disabled={busy || usn.trim().length < 4 || digits.length !== 4}
          onClick={() => void submit()}
          variant="contained"
        >
          Show my bus
        </Button>
        <Typography color="text.secondary" variant="body2">
          No phone number with the college? Ask the transport office for a 4-digit code.
        </Typography>
      </Stack>
    </Paper>
  );
}

function MyBus({ me, onChanged }: { me: Me; onChanged: () => void }) {
  const [now, setNow] = useState(Date.now());
  const run = currentRun(me.runs, now);
  const [live, setLive] = useState<LiveView>();
  const [notifyOn, setNotifyOn] = useState(false);
  const notified = useRef(false);
  const [install, setInstall] = useState<{ prompt: () => Promise<void> }>();

  useEffect(() => {
    const capture = (event: Event) => {
      event.preventDefault();
      setInstall(event as unknown as { prompt: () => Promise<void> });
    };
    window.addEventListener('beforeinstallprompt', capture);
    return () => window.removeEventListener('beforeinstallprompt', capture);
  }, []);

  // Poll the cached live view every 10 seconds; refresh at once when the page is shown again.
  useEffect(() => {
    if (!run?.viewKey) return setLive(undefined);
    const key = run.viewKey;
    const tick = () => {
      setNow(Date.now());
      void call<LiveView>(`/p/live/${key}`)
        .then(setLive)
        .catch(() => undefined);
    };
    tick();
    const timer = window.setInterval(() => {
      if (!document.hidden) tick();
    }, 10_000);
    const shown = () => !document.hidden && tick();
    document.addEventListener('visibilitychange', shown);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', shown);
    };
  }, [run?.viewKey]);

  // Keep the screen on while "notify me" is on, where the browser allows it.
  useEffect(() => {
    if (!notifyOn) return;
    let lock: { release: () => Promise<void> } | undefined;
    void (
      navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<typeof lock> } }
    ).wakeLock
      ?.request('screen')
      .then((value) => (lock = value))
      .catch(() => undefined);
    return () => void lock?.release();
  }, [notifyOn]);

  const stop = run && live?.stops?.[run.stopIndex];
  useEffect(() => {
    if (notifyOn && run && shouldNotify(stop?.eta, now, me.arrivingSoonMin, notified.current)) {
      notified.current = true;
      beep();
    }
  }, [notifyOn, stop?.eta, now, run, me.arrivingSoonMin]);

  async function notComing() {
    if (!run || !window.confirm('Tell the transport office you are not coming today?')) return;
    await call(`/p/runs/${encodeURIComponent(run.runId)}/absent`, { method: 'POST' }).catch(
      () => undefined,
    );
    onChanged();
  }

  async function signOut() {
    await call('/p/logout', { method: 'POST' }).catch(() => undefined);
    localStorage.removeItem(TOKEN_KEY);
    onChanged();
  }

  const headline = run && live ? stopHeadline(live, run.stopIndex, now) : undefined;
  const notices = live?.notices ?? run?.notices ?? [];

  return (
    <Stack spacing={2}>
      <Typography variant="h5">Hi {me.firstName}, here&apos;s your bus</Typography>
      {notices.map((notice) => (
        <Alert key={notice.at} severity="warning">
          {notice.text}
        </Alert>
      ))}
      {run?.status === 'cancelled' && (
        <Alert severity="error">Today&apos;s run is cancelled. {run.cancelReason}</Alert>
      )}
      {!run ? (
        <Paper sx={{ p: 3 }}>
          <Typography variant="h6">No run right now</Typography>
          {me.next && (
            <Typography color="text.secondary">
              Next: {me.next.routeName} ·{' '}
              {new Date(me.next.scheduledStart).toLocaleDateString('en-IN', { weekday: 'long' })}{' '}
              {timeOf(me.next.stopPlannedAt ?? me.next.scheduledStart)}
            </Typography>
          )}
        </Paper>
      ) : (
        <Paper sx={{ p: 3 }}>
          <Typography color="text.secondary" variant="body2">
            Your stop · {run.busName ?? 'Bus'} · {run.routeName}
          </Typography>
          {!run.viewKey ? (
            <>
              <Typography variant="h6" sx={{ mt: 0.5 }}>
                {run.stopName}
              </Typography>
              <Typography color="text.secondary">
                The bus shows here from 30 minutes before your run. Planned at your stop{' '}
                {timeOf(run.stopPlannedAt)}.
              </Typography>
            </>
          ) : !live ? (
            <CircularProgress size={22} sx={{ mt: 1 }} />
          ) : (
            <>
              <Typography
                sx={{
                  fontSize: 30,
                  fontWeight: 800,
                  mt: 0.5,
                  color:
                    headline?.tone === 'bad'
                      ? '#B42318'
                      : headline?.tone === 'good'
                        ? '#067647'
                        : undefined,
                }}
              >
                {headline?.title}
              </Typography>
              {headline?.detail && <Typography>{headline.detail}</Typography>}
              {(live.lateMin ?? 0) >= 2 && (
                <Typography sx={{ color: '#B54708', fontWeight: 650 }}>
                  Running {live.lateMin} min late · planned {timeOf(run.stopPlannedAt)}
                </Typography>
              )}
              {busPosition(live, run.stopIndex) && (
                <Typography color="text.secondary" variant="body2" sx={{ mt: 0.5 }}>
                  {busPosition(live, run.stopIndex)}
                </Typography>
              )}
              {live.bus && stop && (
                <Box sx={{ mt: 2 }}>
                  <PointPicker
                    height={240}
                    points={[{ ...live.bus, label: 'Bus', color: '#155EEF' }]}
                  />
                  <Typography color="text.secondary" variant="caption">
                    Updated {timeOf(live.bus.updatedAt)}
                  </Typography>
                </Box>
              )}
            </>
          )}
          {run.absent && (
            <Alert severity="info" sx={{ mt: 2 }}>
              You told the office you are not coming today.
            </Alert>
          )}
          <Stack direction="row" spacing={1} sx={{ mt: 2, flexWrap: 'wrap', rowGap: 1 }}>
            <Button
              onClick={() => {
                notified.current = false;
                setNotifyOn(!notifyOn);
              }}
              startIcon={notifyOn ? <BellRing size={16} /> : <Bell size={16} />}
              variant={notifyOn ? 'contained' : 'outlined'}
            >
              {notifyOn
                ? `Will alert ${me.arrivingSoonMin} min before`
                : `Notify me ${me.arrivingSoonMin} min before my stop`}
            </Button>
            {!run.absent && run.status !== 'completed' && run.status !== 'cancelled' && (
              <Button onClick={() => void notComing()} startIcon={<UserX size={16} />}>
                Not coming today
              </Button>
            )}
            {me.officePhone && (
              <Button href={`tel:${me.officePhone}`} startIcon={<Phone size={16} />}>
                Call transport office
              </Button>
            )}
          </Stack>
          {notifyOn && (
            <Typography color="text.secondary" variant="body2" sx={{ mt: 1 }}>
              Keep this page open: the alert sounds while it is on screen.
            </Typography>
          )}
        </Paper>
      )}
      {install ? (
        <Button onClick={() => void install.prompt()} variant="outlined">
          Add to Home Screen
        </Button>
      ) : (
        <Typography color="text.secondary" variant="body2">
          Tip: use your browser&apos;s “Add to Home Screen” to open this like an app.
        </Typography>
      )}
      <Typography color="text.secondary" variant="caption">
        This page shows the bus only during your run times.
        {run?.driverName ? ` Driver: ${run.driverName}.` : ''} Your data is deleted when you leave
        the route.
      </Typography>
      <Button
        color="inherit"
        onClick={() => void signOut()}
        size="small"
        startIcon={<LogOut size={14} />}
        sx={{ alignSelf: 'flex-start' }}
      >
        Sign out
      </Button>
    </Stack>
  );
}

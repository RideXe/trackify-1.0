'use client';

import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  MenuItem,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import type { CollegeProfile, Device, RunView, TrackifyClient } from '@trackify/api-client';
import { Megaphone, Printer, QrCode, RefreshCw } from 'lucide-react';
import QRCode from 'qrcode';
import { useCallback, useEffect, useState } from 'react';
import {
  clockTime,
  nextStop,
  posterHtml,
  progress,
  runStatus,
  runTotals,
  shiftLabel,
} from './college-data';

const message = (reason: unknown, fallback: string) =>
  reason instanceof Error ? reason.message : fallback;

/** Today's runs (board 5) with the live run (board 6) beside it. Refreshes every 15 seconds. */
export function RunsPage({
  client,
  devices,
  canDispatch,
}: {
  client: TrackifyClient;
  devices: Device[];
  canDispatch: boolean;
}) {
  const [runs, setRuns] = useState<RunView[]>();
  const [college, setCollege] = useState<CollegeProfile | null>();
  const [half, setHalf] = useState<'morning' | 'evening'>(
    new Date().getHours() < 12 ? 'morning' : 'evening',
  );
  const [selectedId, setSelectedId] = useState<string>();
  const [error, setError] = useState('');

  const load = useCallback(() => {
    client
      .runs()
      .then((result) => {
        setRuns(result.items);
        setError('');
      })
      .catch((reason: unknown) => setError(message(reason, 'Runs unavailable')));
  }, [client]);

  useEffect(() => {
    load();
    void client
      .college()
      .then(setCollege)
      .catch(() => setCollege(null));
    const timer = window.setInterval(() => {
      if (!document.hidden) load();
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [client, load]);

  const now = Date.now();
  const shown = (runs ?? []).filter((run) =>
    half === 'morning' ? run.shift === 'morning' : run.shift !== 'morning',
  );
  const totals = runTotals(shown, now);
  const notStarted = shown.filter((run) => run.status === 'scheduled' && now > run.scheduledStart);
  const selected = runs?.find((run) => run.runId === selectedId);

  return (
    <Stack spacing={3}>
      <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <Box>
          <Typography variant="h4">Today&apos;s runs</Typography>
          <Typography color="text.secondary">
            {college?.arrivalTime
              ? `Buses due at campus by ${college.arrivalTime}`
              : 'Every bus run planned for today'}
          </Typography>
        </Box>
        <Stack direction="row" spacing={1}>
          <Chip
            color={half === 'morning' ? 'primary' : 'default'}
            label="Morning"
            onClick={() => setHalf('morning')}
          />
          <Chip
            color={half === 'evening' ? 'primary' : 'default'}
            label="Evening"
            onClick={() => setHalf('evening')}
          />
          <Button onClick={load} startIcon={<RefreshCw size={15} />}>
            Refresh
          </Button>
        </Stack>
      </Stack>
      {error && <Alert severity="error">{error}</Alert>}
      {!runs && !error && <LinearProgress />}
      {college === null && (
        <Alert severity="info">
          Set up the college first (College setup), then add routes and students.
        </Alert>
      )}
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(5, 1fr)' },
          gap: 2,
        }}
      >
        {[
          ['Scheduled', totals.scheduled],
          ['On the way', totals.onTheWay],
          ['Reached', totals.reached],
          ['Running late', totals.late],
          ['Not started', totals.notStarted],
        ].map(([label, value]) => (
          <Paper key={label} sx={{ p: 2 }}>
            <Typography color="text.secondary" variant="caption">
              {label}
            </Typography>
            <Typography variant="h5">{value}</Typography>
          </Paper>
        ))}
      </Box>
      {notStarted.map((run) => (
        <Alert
          key={run.runId}
          action={
            canDispatch && (
              <Button color="inherit" onClick={() => setSelectedId(run.runId)}>
                Assign spare bus
              </Button>
            )
          }
          severity="error"
        >
          {run.busName ?? 'Bus'} · {run.routeName} has not started. Due{' '}
          {clockTime(run.scheduledStart)}, {run.riders} students waiting.
        </Alert>
      ))}
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', xl: 'minmax(0, 1fr) 460px' },
          gap: 3,
          alignItems: 'start',
        }}
      >
        <TableContainer component={Paper}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Route · bus</TableCell>
                <TableCell>Progress</TableCell>
                <TableCell>Next stop</TableCell>
                <TableCell>Status</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {shown.map((run) => {
                const status = runStatus(run, now);
                const next = nextStop(run);
                return (
                  <TableRow
                    key={run.runId}
                    hover
                    onClick={() => setSelectedId(run.runId)}
                    selected={run.runId === selectedId}
                    sx={{ cursor: 'pointer' }}
                  >
                    <TableCell>
                      <Typography sx={{ fontWeight: 650 }}>{run.routeName}</Typography>
                      <Typography color="text.secondary" variant="caption">
                        {run.busName ?? 'No bus'} · {run.riders} students ·{' '}
                        {shiftLabel(run.shift, college)}
                      </Typography>
                    </TableCell>
                    <TableCell>{progress(run)}</TableCell>
                    <TableCell>{next ? `${next.name} · ${clockTime(next.eta)}` : '—'}</TableCell>
                    <TableCell>
                      <Chip
                        color={status.tone}
                        label={status.label}
                        size="small"
                        variant="outlined"
                      />
                    </TableCell>
                  </TableRow>
                );
              })}
              {runs && !shown.length && (
                <TableRow>
                  <TableCell colSpan={4}>No runs for this part of the day.</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>
        {selected ? (
          <LiveRun
            canDispatch={canDispatch}
            client={client}
            devices={devices}
            onChanged={load}
            run={selected}
          />
        ) : (
          <Paper sx={{ p: 4, textAlign: 'center' }}>
            <Typography color="text.secondary">Pick a run to see it live.</Typography>
          </Paper>
        )}
      </Box>
    </Stack>
  );
}

function LiveRun({
  run,
  client,
  devices,
  canDispatch,
  onChanged,
}: {
  run: RunView;
  client: TrackifyClient;
  devices: Device[];
  canDispatch: boolean;
  onChanged: () => void;
}) {
  const [dialog, setDialog] = useState<'spare' | 'notice' | 'cancel'>();
  const [error, setError] = useState('');
  const now = Date.now();
  const status = runStatus(run, now);
  const over = run.status === 'completed' || run.status === 'cancelled' || run.status === 'missed';

  async function act(
    action: 'spare' | 'notice' | 'cancel' | 'end',
    body: Record<string, unknown> = {},
  ) {
    setError('');
    try {
      await client.runAction(run.runId, action, body);
      setDialog(undefined);
      onChanged();
    } catch (reason) {
      setError(message(reason, 'Could not save'));
      throw reason;
    }
  }

  return (
    <Paper sx={{ p: 2.5 }}>
      <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'start', gap: 1 }}>
        <Box>
          <Typography sx={{ fontWeight: 750 }}>{run.routeName}</Typography>
          <Typography color="text.secondary" variant="body2">
            {run.busName ?? 'No bus'} · {run.riders} students · {run.absentStudentIds.length} not
            coming today
          </Typography>
        </Box>
        <Chip color={status.tone} label={status.label} size="small" />
      </Stack>
      {run.bus && (
        <Typography color="text.secondary" variant="body2" sx={{ mt: 1 }}>
          Last position {clockTime(run.bus.updatedAt)}
          {run.bus.speedKmh !== undefined ? ` · ${Math.round(run.bus.speedKmh)} km/h` : ''}
        </Typography>
      )}
      {run.cancelReason && (
        <Alert severity="info" sx={{ mt: 1 }}>
          Cancelled: {run.cancelReason}
        </Alert>
      )}
      <Stack spacing={0.5} sx={{ mt: 2 }}>
        {run.stops.map((stop, index) => {
          const late =
            (stop.leftAt ?? stop.arrivedAt)
              ? Math.round(((stop.leftAt ?? stop.arrivedAt)! - stop.plannedAt) / 60_000)
              : undefined;
          return (
            <Stack
              key={stop.stopId}
              direction="row"
              spacing={1}
              sx={{ py: 0.5, borderBottom: '1px solid #F0F2F6' }}
            >
              <Typography sx={{ width: 22, color: 'text.secondary' }}>{index + 1}</Typography>
              <Box sx={{ flex: 1 }}>
                <Typography sx={{ fontWeight: stop.state === 'pending' ? 500 : 650, fontSize: 14 }}>
                  {stop.name}
                </Typography>
                <Typography color="text.secondary" variant="caption">
                  {stop.state === 'skipped'
                    ? 'Skipped'
                    : stop.state === 'pending'
                      ? `ETA ${clockTime(run.etas[index])} · planned ${clockTime(stop.plannedAt)}`
                      : `${stop.state === 'arrived' ? 'At stop since' : 'Left'} ${clockTime(stop.leftAt ?? stop.arrivedAt)} · planned ${clockTime(stop.plannedAt)}${stop.estimated ? ' · estimated' : ''}`}
                </Typography>
              </Box>
              {late !== undefined && late > 0 && (
                <Chip color="warning" label={`+${late}`} size="small" variant="outlined" />
              )}
            </Stack>
          );
        })}
      </Stack>
      {run.notices.length > 0 && (
        <Box sx={{ mt: 2 }}>
          <Typography sx={{ fontWeight: 650, fontSize: 14 }}>Notices sent to students</Typography>
          {run.notices.map((notice) => (
            <Typography key={notice.at} variant="body2">
              {clockTime(notice.at)} · {notice.text}
            </Typography>
          ))}
        </Box>
      )}
      {error && (
        <Alert severity="error" sx={{ mt: 2 }}>
          {error}
        </Alert>
      )}
      {canDispatch && !over && (
        <Stack direction="row" spacing={1} sx={{ mt: 2, flexWrap: 'wrap', rowGap: 1 }}>
          <Button
            onClick={() => setDialog('notice')}
            startIcon={<Megaphone size={15} />}
            variant="outlined"
          >
            Tell students
          </Button>
          <Button onClick={() => setDialog('spare')} variant="outlined">
            Assign spare bus
          </Button>
          {run.status === 'live' && (
            <Button onClick={() => void act('end').catch(() => undefined)}>End run</Button>
          )}
          <Button color="error" onClick={() => setDialog('cancel')}>
            Cancel run
          </Button>
        </Stack>
      )}
      {dialog === 'notice' && (
        <TextDialog
          label="Notice (shown on every student's page for this run)"
          max={200}
          onClose={() => setDialog(undefined)}
          onSave={(text) => act('notice', { text })}
          title="Tell students"
        />
      )}
      {dialog === 'cancel' && (
        <TextDialog
          label="Reason (students see it)"
          max={200}
          onClose={() => setDialog(undefined)}
          onSave={(reason) => act('cancel', { reason })}
          title="Cancel this run"
        />
      )}
      {dialog === 'spare' && (
        <SpareDialog
          current={run.deviceId}
          devices={devices}
          onClose={() => setDialog(undefined)}
          onSave={(deviceId, force) => act('spare', { deviceId, force })}
        />
      )}
    </Paper>
  );
}

function TextDialog({
  title,
  label,
  max,
  onClose,
  onSave,
}: {
  title: string;
  label: string;
  max: number;
  onClose: () => void;
  onSave: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState('');
  return (
    <Dialog fullWidth maxWidth="sm" onClose={onClose} open>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <TextField
          fullWidth
          label={label}
          multiline
          minRows={2}
          onChange={(e) => setText(e.target.value)}
          slotProps={{ htmlInput: { maxLength: max } }}
          sx={{ mt: 1 }}
          value={text}
        />
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
        <Button
          disabled={!text.trim()}
          onClick={() => void onSave(text.trim()).catch(() => undefined)}
          variant="contained"
        >
          Send
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function SpareDialog({
  devices,
  current,
  onClose,
  onSave,
}: {
  devices: Device[];
  current?: string;
  onClose: () => void;
  onSave: (deviceId: string, force: boolean) => Promise<void>;
}) {
  const [deviceId, setDeviceId] = useState('');
  const [needsForce, setNeedsForce] = useState(false);
  const [error, setError] = useState('');
  async function save(force: boolean) {
    setError('');
    try {
      await onSave(deviceId, force);
    } catch (reason) {
      const text = message(reason, 'Could not move the run');
      if (text.includes('has not reported')) setNeedsForce(true);
      setError(text);
    }
  }
  return (
    <Dialog fullWidth maxWidth="xs" onClose={onClose} open>
      <DialogTitle>Assign spare bus</DialogTitle>
      <DialogContent>
        <TextField
          fullWidth
          label="Spare bus"
          onChange={(e) => setDeviceId(e.target.value)}
          select
          sx={{ mt: 1 }}
          value={deviceId}
        >
          {devices
            .filter((device) => device.deviceId !== current)
            .map((device) => (
              <MenuItem key={device.deviceId} value={device.deviceId}>
                {device.name}
              </MenuItem>
            ))}
        </TextField>
        <Typography color="text.secondary" variant="body2" sx={{ mt: 1 }}>
          Stops already done keep their times. Students&apos; pages switch to the spare bus by
          themselves.
        </Typography>
        {error && (
          <Alert severity="warning" sx={{ mt: 1 }}>
            {error}
          </Alert>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        {needsForce && (
          <Button color="warning" onClick={() => void save(true)}>
            Assign anyway
          </Button>
        )}
        <Button disabled={!deviceId} onClick={() => void save(false)} variant="contained">
          Assign
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/** The bus's student QR code on its vehicle page: print the poster, copy the link, or rotate it. */
export function BusQrPanel({
  client,
  device,
  admin,
}: {
  client: TrackifyClient;
  device: Device;
  admin: boolean;
}) {
  const [link, setLink] = useState<string>();
  const [image, setImage] = useState<string>();
  const [error, setError] = useState('');

  const show = useCallback(async (value: { link: string }) => {
    setLink(value.link);
    setImage(await QRCode.toDataURL(value.link, { width: 480, margin: 1 }));
  }, []);

  useEffect(() => {
    client
      .busQr(device.deviceId)
      .then(show)
      .catch((reason: unknown) => setError(message(reason, 'QR code unavailable')));
  }, [client, device.deviceId, show]);

  async function print() {
    if (!image) return;
    const college = await client.college().catch(() => null);
    const page = window.open('', '_blank');
    if (!page) return setError('Allow pop-ups for this site to print the poster.');
    page.document.write(
      posterHtml({
        college: college?.name ?? 'Your college',
        busName: device.name,
        qrDataUrl: image,
      }),
    );
    page.document.close();
    window.setTimeout(() => page.print(), 300);
  }

  return (
    <Paper sx={{ p: 2 }}>
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mb: 1 }}>
        <QrCode size={18} />
        <Typography sx={{ fontWeight: 700 }}>Student QR code</Typography>
      </Stack>
      {error && <Alert severity="warning">{error}</Alert>}
      {image && (
        <Box
          alt="Bus QR code"
          component="img"
          src={image}
          sx={{ width: 180, height: 180, display: 'block', mx: 'auto' }}
        />
      )}
      <Typography color="text.secondary" variant="body2" sx={{ my: 1 }}>
        Stick the poster inside the bus and on the notice board. Students scan it once, sign in with
        their USN, and add the page to their home screen.
      </Typography>
      <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1 }}>
        <Button
          disabled={!image}
          onClick={() => void print()}
          size="small"
          startIcon={<Printer size={15} />}
          variant="contained"
        >
          Print poster
        </Button>
        <Button
          disabled={!link}
          onClick={() => link && void navigator.clipboard.writeText(link)}
          size="small"
        >
          Copy link
        </Button>
        {admin && (
          <Button
            color="warning"
            onClick={() => {
              if (
                !window.confirm(
                  'Make a new QR code? The old poster stops working; signed-in students are not affected.',
                )
              )
                return;
              void client.rotateBusQr(device.deviceId).then(show);
            }}
            size="small"
          >
            New code
          </Button>
        )}
      </Stack>
    </Paper>
  );
}

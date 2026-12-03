'use client';

import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  IconButton,
  LinearProgress,
  List,
  ListItemButton,
  ListItemText,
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
import {
  defaultCollegeRules,
  type BusRoute,
  type CollegeProfile,
  type Device,
  type Stop,
  type Student,
  type TrackifyClient,
} from '@trackify/api-client';
import { ArrowDown, ArrowUp, Download, Plus, Trash2, Upload } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { PointPicker } from './point-picker';

const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const message = (reason: unknown, fallback: string) =>
  reason instanceof Error ? reason.message : fallback;

/** College setup (board 1): details, campus gate, working days, holidays and timings. */
export function CollegeSetupPage({ client, admin }: { client: TrackifyClient; admin: boolean }) {
  const [college, setCollege] = useState<CollegeProfile>();
  const [holiday, setHoliday] = useState('');
  const [status, setStatus] = useState<{ ok: boolean; text: string }>();

  useEffect(() => {
    client
      .college()
      .then((value) =>
        setCollege(
          value ?? {
            name: '',
            workingDays: [1, 2, 3, 4, 5, 6],
            holidays: [],
            arrivalTime: '08:45',
            dismissalBatches: [{ batchId: 'b1', time: '16:15' }],
            rules: defaultCollegeRules,
          },
        ),
      )
      .catch((reason: unknown) =>
        setStatus({ ok: false, text: message(reason, 'College unavailable') }),
      );
  }, [client]);

  if (!college) return status ? <Alert severity="error">{status.text}</Alert> : <LinearProgress />;
  const set = (changes: Partial<CollegeProfile>) => setCollege({ ...college, ...changes });

  async function save() {
    setStatus(undefined);
    try {
      setCollege(await client.saveCollege(college!));
      setStatus({ ok: true, text: "Saved. Today's and tomorrow's runs are being planned." });
    } catch (reason) {
      setStatus({ ok: false, text: message(reason, 'Could not save') });
    }
  }

  return (
    <Stack spacing={3}>
      <Box>
        <Typography variant="h4">College setup</Typography>
        <Typography color="text.secondary">You can come back and change anything later.</Typography>
      </Box>
      <Paper sx={{ p: 2.5 }}>
        <Stack spacing={2}>
          <TextField
            disabled={!admin}
            label="College name *"
            onChange={(e) => set({ name: e.target.value })}
            value={college.name}
          />
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              disabled={!admin}
              fullWidth
              label="Transport in-charge"
              onChange={(e) => set({ inChargeName: e.target.value })}
              value={college.inChargeName ?? ''}
            />
            <TextField
              disabled={!admin}
              fullWidth
              label="In-charge phone (shown to students)"
              onChange={(e) => set({ inChargePhone: e.target.value })}
              value={college.inChargePhone ?? ''}
            />
            <TextField
              disabled={!admin}
              fullWidth
              label="Emergency contact"
              onChange={(e) => set({ emergencyPhone: e.target.value })}
              value={college.emergencyPhone ?? ''}
            />
          </Stack>
          <Box>
            <Typography sx={{ fontWeight: 650, mb: 1 }}>Campus gate *</Typography>
            <Typography color="text.secondary" variant="body2" sx={{ mb: 1 }}>
              Click the gate buses enter. A morning run ends by itself when the bus enters this
              zone.
            </Typography>
            <PointPicker
              height={300}
              onMove={(_, latitude, longitude) =>
                admin &&
                set({ gate: { radiusM: college.gate?.radiusM ?? 100, latitude, longitude } })
              }
              onPick={(latitude, longitude) =>
                admin &&
                set({ gate: { radiusM: college.gate?.radiusM ?? 100, latitude, longitude } })
              }
              points={college.gate ? [{ ...college.gate, label: 'Gate', color: '#079455' }] : []}
            />
          </Box>
          <Box>
            <Typography sx={{ fontWeight: 650, mb: 1 }}>Working days *</Typography>
            <Stack direction="row" spacing={1}>
              {weekdays.map((day, index) => {
                const on = college.workingDays.includes(index);
                return (
                  <Chip
                    key={day}
                    color={on ? 'primary' : 'default'}
                    disabled={!admin}
                    label={day}
                    onClick={() =>
                      set({
                        workingDays: on
                          ? college.workingDays.filter((value) => value !== index)
                          : [...college.workingDays, index].sort(),
                      })
                    }
                    variant={on ? 'filled' : 'outlined'}
                  />
                );
              })}
            </Stack>
          </Box>
          <Box>
            <Typography sx={{ fontWeight: 650, mb: 1 }}>Holidays</Typography>
            <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', gap: 1 }}>
              {college.holidays.map((day) => (
                <Chip
                  key={day}
                  label={day}
                  onDelete={
                    admin
                      ? () => set({ holidays: college.holidays.filter((value) => value !== day) })
                      : undefined
                  }
                />
              ))}
              {admin && (
                <Stack direction="row" spacing={1}>
                  <TextField
                    onChange={(e) => setHoliday(e.target.value)}
                    size="small"
                    slotProps={{ inputLabel: { shrink: true } }}
                    type="date"
                    value={holiday}
                  />
                  <Button
                    disabled={!holiday}
                    onClick={() => {
                      set({ holidays: [...new Set([...college.holidays, holiday])].sort() });
                      setHoliday('');
                    }}
                  >
                    Add holiday
                  </Button>
                </Stack>
              )}
            </Stack>
          </Box>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              disabled={!admin}
              label="Buses reach campus by"
              onChange={(e) => set({ arrivalTime: e.target.value })}
              slotProps={{ inputLabel: { shrink: true } }}
              type="time"
              value={college.arrivalTime}
            />
            {college.dismissalBatches.map((batch, index) => (
              <TextField
                key={batch.batchId}
                disabled={!admin}
                label={`Dismissal · batch ${index + 1}`}
                onChange={(e) =>
                  set({
                    dismissalBatches: college.dismissalBatches.map((item) =>
                      item.batchId === batch.batchId ? { ...item, time: e.target.value } : item,
                    ),
                  })
                }
                slotProps={{ inputLabel: { shrink: true } }}
                type="time"
                value={batch.time}
              />
            ))}
            {admin && college.dismissalBatches.length < 6 && (
              <Button
                onClick={() =>
                  set({
                    dismissalBatches: [
                      ...college.dismissalBatches,
                      { batchId: `b${college.dismissalBatches.length + 1}`, time: '17:15' },
                    ],
                  })
                }
                startIcon={<Plus size={16} />}
              >
                Add dismissal batch
              </Button>
            )}
          </Stack>
          <Typography color="text.secondary" variant="body2">
            Each route gets one morning run and one evening run per batch.
          </Typography>
          <Typography sx={{ fontWeight: 650 }}>Rules</Typography>
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            {(
              [
                ['speedLimitKmh', 'Speed limit (km/h)'],
                ['lateAfterMin', 'Late alert after (min)'],
                ['arrivingSoonMin', '"Arriving soon" (min before stop)'],
                ['notStartedAfterMin', 'Not started alert after (min)'],
              ] as const
            ).map(([key, label]) => (
              <TextField
                key={key}
                disabled={!admin}
                label={label}
                onChange={(e) =>
                  set({
                    rules: {
                      ...college.rules,
                      [key]: Number(e.target.value.replace(/\D/g, '')) || 0,
                    },
                  })
                }
                value={college.rules[key]}
              />
            ))}
          </Stack>
          {status && <Alert severity={status.ok ? 'success' : 'error'}>{status.text}</Alert>}
          {admin && (
            <Box>
              <Button
                disabled={!college.name.trim() || !college.gate}
                onClick={() => void save()}
                variant="contained"
              >
                Save
              </Button>
            </Box>
          )}
        </Stack>
      </Paper>
    </Stack>
  );
}

const newStop = (latitude: number, longitude: number, index: number, after?: Stop): Stop => ({
  stopId: Math.random().toString(36).slice(2, 10),
  name: `Stop ${index + 1}`,
  latitude,
  longitude,
  radiusM: 100,
  time: after ? addMinutes(after.time, 7) : '07:30',
});

function addMinutes(time: string, minutes: number) {
  const [hour, minute] = time.split(':').map(Number) as [number, number];
  const total = (hour * 60 + minute + minutes) % 1440;
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** Routes and stops (board 3): click the map to add stops in order. */
export function BusRoutesPage({
  client,
  admin,
  devices,
}: {
  client: TrackifyClient;
  admin: boolean;
  devices: Device[];
}) {
  const [routes, setRoutes] = useState<BusRoute[]>();
  const [editing, setEditing] = useState<BusRoute | Omit<BusRoute, 'routeId'>>();
  const [shift, setShift] = useState<'morning' | 'evening'>('morning');
  const [status, setStatus] = useState<{ ok: boolean; text: string }>();

  const load = useCallback(() => {
    client
      .busRoutes()
      .then((result) => setRoutes(result.items))
      .catch((reason: unknown) =>
        setStatus({ ok: false, text: message(reason, 'Routes unavailable') }),
      );
  }, [client]);
  useEffect(load, [load]);

  const stops = editing
    ? shift === 'morning'
      ? editing.morning.stops
      : editing.evening.stops
    : [];
  const setStops = (next: Stop[]) =>
    editing &&
    setEditing(
      shift === 'morning'
        ? { ...editing, morning: { stops: next } }
        : { ...editing, evening: { ...editing.evening, stops: next } },
    );

  async function save() {
    if (!editing) return;
    setStatus(undefined);
    try {
      const saved = await client.saveBusRoute(editing);
      setEditing(saved);
      setStatus({ ok: true, text: 'Saved. Changes apply from the next run.' });
      load();
    } catch (reason) {
      setStatus({ ok: false, text: message(reason, 'Could not save') });
    }
  }

  async function evening() {
    if (!editing || !('routeId' in editing)) return;
    try {
      setEditing(await client.eveningFromMorning(editing.routeId));
      setShift('evening');
    } catch (reason) {
      setStatus({ ok: false, text: message(reason, 'Could not create the evening run') });
    }
  }

  return (
    <Stack spacing={3}>
      <Stack direction="row" sx={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <Box>
          <Typography variant="h4">Routes and stops</Typography>
          <Typography color="text.secondary">
            {routes
              ? `${routes.length} routes · ${routes.reduce((sum, route) => sum + route.morning.stops.length, 0)} stops`
              : ''}
          </Typography>
        </Box>
        {admin && (
          <Button
            onClick={() => {
              setEditing({
                name: '',
                morning: { stops: [] },
                evening: { batchIds: [], stops: [] },
                active: true,
              });
              setShift('morning');
            }}
            startIcon={<Plus size={16} />}
            variant="contained"
          >
            New route
          </Button>
        )}
      </Stack>
      {!routes && <LinearProgress />}
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr', lg: '300px minmax(0, 1fr)' },
          gap: 3,
          alignItems: 'start',
        }}
      >
        <Paper>
          <List disablePadding>
            {(routes ?? []).map((route) => (
              <ListItemButton
                key={route.routeId}
                onClick={() => {
                  setEditing(route);
                  setShift('morning');
                  setStatus(undefined);
                }}
                selected={
                  editing !== undefined && 'routeId' in editing && editing.routeId === route.routeId
                }
                sx={{ borderBottom: 1, borderColor: 'divider' }}
              >
                <ListItemText
                  primary={route.name}
                  secondary={`${route.deviceId ? (devices.find((d) => d.deviceId === route.deviceId)?.name ?? 'Bus') : 'No bus assigned'} · ${route.morning.stops.length} stops`}
                />
              </ListItemButton>
            ))}
          </List>
        </Paper>
        {editing ? (
          <Paper sx={{ p: 2.5 }}>
            <Stack spacing={2}>
              <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
                <TextField
                  disabled={!admin}
                  fullWidth
                  label="Route name"
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  value={editing.name}
                />
                <TextField
                  disabled={!admin}
                  fullWidth
                  label="Bus"
                  onChange={(e) =>
                    setEditing({ ...editing, deviceId: e.target.value || undefined })
                  }
                  select
                  value={editing.deviceId ?? ''}
                >
                  <MenuItem value="">No bus yet</MenuItem>
                  {devices.map((device) => (
                    <MenuItem key={device.deviceId} value={device.deviceId}>
                      {device.name}
                    </MenuItem>
                  ))}
                </TextField>
              </Stack>
              <Stack direction="row" spacing={1}>
                <Chip
                  color={shift === 'morning' ? 'primary' : 'default'}
                  label="Morning · to campus"
                  onClick={() => setShift('morning')}
                />
                <Chip
                  color={shift === 'evening' ? 'primary' : 'default'}
                  label="Evening"
                  onClick={() => setShift('evening')}
                />
              </Stack>
              <Typography color="text.secondary" variant="body2">
                Click the map to add a stop · drag a stop to move it.
              </Typography>
              <PointPicker
                onMove={(index, latitude, longitude) =>
                  admin &&
                  setStops(
                    stops.map((stop, at) =>
                      at === index ? { ...stop, latitude, longitude } : stop,
                    ),
                  )
                }
                onPick={(latitude, longitude) =>
                  admin &&
                  setStops([...stops, newStop(latitude, longitude, stops.length, stops.at(-1))])
                }
                points={stops.map((stop, index) => ({ ...stop, label: String(index + 1) }))}
              />
              <TableContainer>
                <Table size="small">
                  <TableHead>
                    <TableRow>
                      <TableCell>#</TableCell>
                      <TableCell>Stop</TableCell>
                      <TableCell>Time</TableCell>
                      <TableCell>Radius (m)</TableCell>
                      <TableCell />
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {stops.map((stop, index) => (
                      <TableRow key={stop.stopId}>
                        <TableCell>{index + 1}</TableCell>
                        <TableCell>
                          <TextField
                            disabled={!admin}
                            onChange={(e) =>
                              setStops(
                                stops.map((item) =>
                                  item.stopId === stop.stopId
                                    ? { ...item, name: e.target.value }
                                    : item,
                                ),
                              )
                            }
                            size="small"
                            value={stop.name}
                          />
                        </TableCell>
                        <TableCell>
                          <TextField
                            disabled={!admin}
                            onChange={(e) =>
                              setStops(
                                stops.map((item) =>
                                  item.stopId === stop.stopId
                                    ? { ...item, time: e.target.value }
                                    : item,
                                ),
                              )
                            }
                            size="small"
                            type="time"
                            value={stop.time}
                          />
                        </TableCell>
                        <TableCell>
                          <TextField
                            disabled={!admin}
                            onChange={(e) =>
                              setStops(
                                stops.map((item) =>
                                  item.stopId === stop.stopId
                                    ? {
                                        ...item,
                                        radiusM: Number(e.target.value.replace(/\D/g, '')) || 100,
                                      }
                                    : item,
                                ),
                              )
                            }
                            size="small"
                            sx={{ width: 90 }}
                            value={stop.radiusM}
                          />
                        </TableCell>
                        <TableCell sx={{ whiteSpace: 'nowrap' }}>
                          {admin && (
                            <>
                              <IconButton
                                disabled={index === 0}
                                onClick={() => {
                                  const next = [...stops];
                                  [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
                                  setStops(next);
                                }}
                                size="small"
                              >
                                <ArrowUp size={15} />
                              </IconButton>
                              <IconButton
                                disabled={index === stops.length - 1}
                                onClick={() => {
                                  const next = [...stops];
                                  [next[index + 1], next[index]] = [next[index]!, next[index + 1]!];
                                  setStops(next);
                                }}
                                size="small"
                              >
                                <ArrowDown size={15} />
                              </IconButton>
                              <IconButton
                                onClick={() =>
                                  setStops(stops.filter((item) => item.stopId !== stop.stopId))
                                }
                                size="small"
                              >
                                <Trash2 size={15} />
                              </IconButton>
                            </>
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
              {shift === 'morning' && 'routeId' in editing && admin && (
                <Alert
                  action={
                    <Button onClick={() => void evening()}>Create evening run from morning</Button>
                  }
                  severity="info"
                >
                  Evening run: same stops in reverse, times worked out from the dismissal. Edit if
                  the evening path differs.
                </Alert>
              )}
              {status && <Alert severity={status.ok ? 'success' : 'error'}>{status.text}</Alert>}
              {admin && (
                <Stack direction="row" spacing={1}>
                  <Button
                    disabled={!editing.name.trim()}
                    onClick={() => void save()}
                    variant="contained"
                  >
                    Save route
                  </Button>
                  {'routeId' in editing && (
                    <Button
                      color="error"
                      onClick={() => {
                        if (!window.confirm('Delete this route? Students on it lose their stop.'))
                          return;
                        void client.deleteBusRoute(editing.routeId).then(() => {
                          setEditing(undefined);
                          load();
                        });
                      }}
                    >
                      Delete
                    </Button>
                  )}
                </Stack>
              )}
            </Stack>
          </Paper>
        ) : (
          <Paper sx={{ p: 4, textAlign: 'center' }}>
            <Typography color="text.secondary">Pick a route or create a new one.</Typography>
          </Paper>
        )}
      </Box>
    </Stack>
  );
}

/** Students (board 4): who rides which bus from which stop, with import and consent status. */
export function StudentsPage({ client, admin }: { client: TrackifyClient; admin: boolean }) {
  const [students, setStudents] = useState<Student[]>();
  const [routes, setRoutes] = useState<BusRoute[]>([]);
  const [search, setSearch] = useState('');
  const [importing, setImporting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    Promise.all([client.students(), client.busRoutes()])
      .then(([list, routeList]) => {
        setStudents(list.items);
        setRoutes(routeList.items);
      })
      .catch((reason: unknown) => setError(message(reason, 'Students unavailable')));
  }, [client]);
  useEffect(load, [load]);

  const routeOf = useMemo(() => new Map(routes.map((route) => [route.routeId, route])), [routes]);
  const shown = (students ?? []).filter((student) => {
    const text = `${student.name} ${student.usn}`.toLowerCase();
    return text.includes(search.trim().toLowerCase());
  });
  const totals = {
    total: students?.length ?? 0,
    stop: students?.filter((student) => student.morning).length ?? 0,
    consent: students?.filter((student) => !student.consentAt).length ?? 0,
    opened: students?.filter((student) => student.lastOpenedAt).length ?? 0,
  };

  function exportCsv() {
    const header = ['Name', 'USN', 'Phone', 'Route', 'Stop', 'Consent', 'Opened'];
    const rows = (students ?? []).map((student) => {
      const route = student.morning ? routeOf.get(student.morning.routeId) : undefined;
      return [
        student.name,
        student.usn,
        student.phone ?? '',
        route?.name ?? '',
        route?.morning.stops.find((stop) => stop.stopId === student.morning?.stopId)?.name ?? '',
        student.consentAt ? 'Given' : 'Pending',
        student.lastOpenedAt ? 'Yes' : 'Not yet',
      ];
    });
    const csv = [header, ...rows]
      .map((row) =>
        row
          .map(
            (cell) =>
              `"${String(cell)
                .replace(/^([=+\-@])/, "'$1")
                .replace(/"/g, '""')}"`,
          )
          .join(','),
      )
      .join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'students.csv';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <Stack spacing={3}>
      <Stack
        direction={{ xs: 'column', md: 'row' }}
        sx={{ justifyContent: 'space-between', gap: 2 }}
      >
        <Box>
          <Typography variant="h4">Students</Typography>
          <Typography color="text.secondary">Who rides which bus, from which stop</Typography>
        </Box>
        <Stack direction="row" spacing={1}>
          <Button onClick={exportCsv} startIcon={<Download size={16} />} variant="outlined">
            Export
          </Button>
          {admin && (
            <>
              <Button
                onClick={() => setImporting(true)}
                startIcon={<Upload size={16} />}
                variant="outlined"
              >
                Import CSV
              </Button>
              <Button
                onClick={() => setAdding(true)}
                startIcon={<Plus size={16} />}
                variant="contained"
              >
                Add student
              </Button>
            </>
          )}
        </Stack>
      </Stack>
      {error && <Alert severity="error">{error}</Alert>}
      <Box
        sx={{
          display: 'grid',
          gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(4, 1fr)' },
          gap: 2,
        }}
      >
        {[
          ['Total', totals.total],
          ['Stop assigned', totals.stop],
          ['Consent pending', totals.consent],
          ['Opened their page', totals.opened],
        ].map(([label, value]) => (
          <Paper key={label} sx={{ p: 2 }}>
            <Typography color="text.secondary" variant="caption">
              {label}
            </Typography>
            <Typography variant="h5">{value}</Typography>
          </Paper>
        ))}
      </Box>
      <TextField
        label="Search by name or USN"
        onChange={(e) => setSearch(e.target.value)}
        size="small"
        value={search}
      />
      {!students ? (
        <LinearProgress />
      ) : (
        <TableContainer component={Paper}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Student</TableCell>
                <TableCell>Route · stop</TableCell>
                <TableCell>Pass</TableCell>
                <TableCell>Consent</TableCell>
                <TableCell>Page</TableCell>
                <TableCell />
              </TableRow>
            </TableHead>
            <TableBody>
              {shown.map((student) => {
                const route = student.morning ? routeOf.get(student.morning.routeId) : undefined;
                const stop = route?.morning.stops.find(
                  (item) => item.stopId === student.morning?.stopId,
                );
                return (
                  <TableRow key={student.studentId}>
                    <TableCell>
                      <Typography sx={{ fontWeight: 650 }}>{student.name}</Typography>
                      <Typography color="text.secondary" variant="caption">
                        {student.usn}
                        {student.department ? ` · ${student.department}` : ''}
                        {student.year ? ` · ${student.year}` : ''}
                      </Typography>
                    </TableCell>
                    <TableCell>
                      {route && stop ? (
                        `${route.name} · ${stop.name}`
                      ) : (
                        <Chip color="warning" label="No stop yet" size="small" />
                      )}
                    </TableCell>
                    <TableCell>
                      {student.passValidUntil ? `Till ${student.passValidUntil}` : '—'}
                    </TableCell>
                    <TableCell>{student.consentAt ? 'Given' : 'Pending'}</TableCell>
                    <TableCell>
                      {student.lastOpenedAt
                        ? `Opened ${new Date(student.lastOpenedAt).toLocaleDateString('en-IN')}`
                        : 'Not opened'}
                    </TableCell>
                    <TableCell sx={{ whiteSpace: 'nowrap' }}>
                      {admin && !student.phone && (
                        <Button
                          onClick={() => {
                            const pin = window.prompt(
                              'A 4-digit code for this student to sign in with:',
                            );
                            if (pin && /^\d{4}$/.test(pin))
                              void client.setStudentPin(student.studentId, pin).then(load);
                          }}
                          size="small"
                        >
                          {student.hasPin ? 'New PIN' : 'Set PIN'}
                        </Button>
                      )}
                      {admin && (
                        <IconButton
                          onClick={() => {
                            if (!window.confirm(`Remove ${student.name}? Their data is deleted.`))
                              return;
                            void client.deleteStudent(student.studentId).then(load);
                          }}
                          size="small"
                        >
                          <Trash2 size={15} />
                        </IconButton>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      {importing && (
        <ImportDialog client={client} onClose={() => setImporting(false)} onDone={load} />
      )}
      {adding && (
        <AddStudentDialog
          client={client}
          onClose={() => setAdding(false)}
          onDone={load}
          routes={routes}
        />
      )}
    </Stack>
  );
}

function ImportDialog({
  client,
  onClose,
  onDone,
}: {
  client: TrackifyClient;
  onClose: () => void;
  onDone: () => void;
}) {
  const [csv, setCsv] = useState('');
  const [result, setResult] = useState<Awaited<ReturnType<TrackifyClient['importStudents']>>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(dryRun: boolean) {
    setBusy(true);
    setError('');
    try {
      const outcome = await client.importStudents(csv, dryRun);
      setResult(outcome);
      if (!dryRun) onDone();
    } catch (reason) {
      setError(message(reason, 'Import failed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog fullWidth maxWidth="md" onClose={onClose} open>
      <DialogTitle>Import students</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <Typography color="text.secondary" variant="body2">
            Columns: Name, USN, Phone, Route, Stop · optional Department, Year, Pass valid until,
            Evening route, Evening stop, Batch. Routes and stops are matched by name; anything
            unmatched is listed for you to fix.
          </Typography>
          <Button
            component="label"
            startIcon={<Upload size={16} />}
            sx={{ alignSelf: 'flex-start' }}
            variant="outlined"
          >
            Choose CSV file
            <input
              accept=".csv,text/csv"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void file.text().then(setCsv);
              }}
              type="file"
            />
          </Button>
          {csv && (
            <Typography variant="body2">
              {csv.split(/\r?\n/).filter(Boolean).length - 1} rows read.
            </Typography>
          )}
          {result && (
            <Alert severity={result.errors.length ? 'warning' : 'success'}>
              {result.added !== undefined
                ? `${result.added} added, ${result.alreadyListed ?? 0} already on the list.`
                : `${result.ready ?? 0} ready to import.`}
              {result.errors.slice(0, 20).map((item) => (
                <div key={`${item.line}-${item.message}`}>
                  Line {item.line}: {item.message}
                </div>
              ))}
              {result.errors.length > 20 && <div>…and {result.errors.length - 20} more</div>}
            </Alert>
          )}
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
        <Button disabled={!csv || busy} onClick={() => void run(true)}>
          Check
        </Button>
        <Button
          disabled={!csv || busy || result?.ready === undefined}
          onClick={() => void run(false)}
          variant="contained"
        >
          Import
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function AddStudentDialog({
  client,
  routes,
  onClose,
  onDone,
}: {
  client: TrackifyClient;
  routes: BusRoute[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [form, setForm] = useState({
    name: '',
    usn: '',
    phone: '',
    routeId: '',
    stopId: '',
    passValidUntil: '',
  });
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState('');
  const route = routes.find((item) => item.routeId === form.routeId);

  async function save() {
    setError('');
    try {
      await client.addStudent({
        name: form.name,
        usn: form.usn,
        phone: form.phone || undefined,
        passValidUntil: form.passValidUntil || undefined,
        ...(form.routeId &&
          form.stopId && { morning: { routeId: form.routeId, stopId: form.stopId } }),
      });
      onDone();
      onClose();
    } catch (reason) {
      setError(message(reason, 'Could not add'));
    }
  }

  return (
    <Dialog fullWidth maxWidth="sm" onClose={onClose} open>
      <DialogTitle>Add student</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <TextField
            label="Name *"
            onChange={(e) => setForm({ ...form, name: e.target.value })}
            value={form.name}
          />
          <Stack direction="row" spacing={2}>
            <TextField
              fullWidth
              label="USN *"
              onChange={(e) => setForm({ ...form, usn: e.target.value })}
              value={form.usn}
            />
            <TextField
              fullWidth
              label="Phone"
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              value={form.phone}
            />
          </Stack>
          <Stack direction="row" spacing={2}>
            <TextField
              fullWidth
              label="Route"
              onChange={(e) => setForm({ ...form, routeId: e.target.value, stopId: '' })}
              select
              value={form.routeId}
            >
              <MenuItem value="">No route yet</MenuItem>
              {routes.map((item) => (
                <MenuItem key={item.routeId} value={item.routeId}>
                  {item.name}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              disabled={!route}
              fullWidth
              label="Stop"
              onChange={(e) => setForm({ ...form, stopId: e.target.value })}
              select
              value={form.stopId}
            >
              {(route?.morning.stops ?? []).map((stop) => (
                <MenuItem key={stop.stopId} value={stop.stopId}>
                  {stop.name}
                </MenuItem>
              ))}
            </TextField>
          </Stack>
          <TextField
            label="Pass valid until"
            onChange={(e) => setForm({ ...form, passValidUntil: e.target.value })}
            slotProps={{ inputLabel: { shrink: true } }}
            type="date"
            value={form.passValidUntil}
          />
          <FormControlLabel
            control={<Checkbox checked={consent} onChange={(e) => setConsent(e.target.checked)} />}
            label="The college has this student's agreement to track the bus for them. The student also confirms on their page."
          />
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          disabled={!form.name.trim() || !form.usn.trim() || !consent}
          onClick={() => void save()}
          variant="contained"
        >
          Add
        </Button>
      </DialogActions>
    </Dialog>
  );
}

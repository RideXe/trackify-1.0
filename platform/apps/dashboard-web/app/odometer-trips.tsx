'use client';

import {
  Alert,
  Box,
  Button,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  List,
  ListItemButton,
  ListItemText,
  MenuItem,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import type { Device, DutyTrip, TrackifyClient } from '@trackify/api-client';
import { FileText } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { dutyTripLabel, dutyTripTone, reviewLabels } from './odometer-data';
import { dutyTripSheetHtml, printHtml } from './trip-sheet';

const day = 86_400_000;
const periods = [
  { label: 'Today', from: () => new Date().setHours(0, 0, 0, 0) },
  { label: 'Last 7 days', from: () => new Date().setHours(0, 0, 0, 0) - 6 * day },
  { label: 'Last 30 days', from: () => new Date().setHours(0, 0, 0, 0) - 29 * day },
];
const clock = (ms: number) =>
  new Date(ms).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
const km = (value: number | undefined) =>
  value === undefined ? '—' : `${value.toLocaleString('en-IN', { maximumFractionDigits: 1 })} km`;

/** Duty trips: from the driver's Start trip to End trip, with both readings and photos. */
export function OdometerTrips({
  client,
  devices,
  admin,
}: {
  client: TrackifyClient;
  devices: Device[];
  admin: boolean;
}) {
  const [period, setPeriod] = useState(periods[1]!.label);
  const [deviceId, setDeviceId] = useState('');
  const [trips, setTrips] = useState<DutyTrip[]>();
  const [selected, setSelected] = useState<DutyTrip>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const latest = useRef(0);

  const load = useCallback(async () => {
    const request = ++latest.current;
    setLoading(true);
    setError('');
    try {
      const chosen = periods.find((item) => item.label === period) ?? periods[0]!;
      const result = await client.odometerTrips(chosen.from(), Date.now(), deviceId || undefined);
      if (request === latest.current) setTrips(result.items);
    } catch (reason) {
      if (request === latest.current)
        setError(reason instanceof Error ? reason.message : 'Duty trips unavailable');
    } finally {
      if (request === latest.current) setLoading(false);
    }
  }, [client, period, deviceId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function printSheet() {
    const company = (await client.organisation().catch(() => undefined))?.name ?? 'Trackify';
    const shown = (trips ?? []).filter((trip) => trip.status !== 'open');
    if (!printHtml(dutyTripSheetHtml({ company, title: `Duty trips · ${period}`, trips: shown })))
      setError('Allow pop-ups for this site to open the trip sheet.');
  }

  const replace = (updated: DutyTrip) => {
    const same = (trip: DutyTrip) =>
      trip.deviceId === updated.deviceId && trip.clientId === updated.clientId;
    setTrips((current) => current?.map((trip) => (same(trip) ? { ...trip, ...updated } : trip)));
    setSelected((current) => (current && same(current) ? { ...current, ...updated } : current));
  };

  return (
    <Stack spacing={2}>
      <Stack
        direction={{ xs: 'column', sm: 'row' }}
        spacing={1.5}
        sx={{ alignItems: { sm: 'center' } }}
      >
        {periods.map((item) => (
          <Chip
            key={item.label}
            color={period === item.label ? 'primary' : 'default'}
            label={item.label}
            onClick={() => setPeriod(item.label)}
            variant={period === item.label ? 'filled' : 'outlined'}
          />
        ))}
        <Button
          disabled={!trips?.length}
          onClick={() => void printSheet()}
          startIcon={<FileText size={16} />}
          variant="outlined"
        >
          Trip sheet
        </Button>
        <TextField
          select
          label="Vehicle"
          onChange={(event) => setDeviceId(event.target.value)}
          size="small"
          sx={{ minWidth: 200 }}
          value={deviceId}
        >
          <MenuItem value="">All vehicles</MenuItem>
          {devices.map((device) => (
            <MenuItem key={device.deviceId} value={device.deviceId}>
              {device.name}
            </MenuItem>
          ))}
        </TextField>
      </Stack>
      <Typography color="text.secondary" variant="body2">
        Cars and taxis: the driver enters the odometer with a photo at Start trip and End trip. A
        trip is flagged when odometer and tracked km differ by more than 15% and 2 km.
      </Typography>
      {loading && <LinearProgress />}
      {error && <Alert severity="error">{error}</Alert>}
      {trips && !trips.length && !loading && (
        <Paper sx={{ p: 4, textAlign: 'center' }}>
          <Typography color="text.secondary">No duty trips in this period.</Typography>
        </Paper>
      )}
      {trips && trips.length > 0 && (
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: '1fr', lg: '440px minmax(0, 1fr)' },
            gap: 3,
            alignItems: 'start',
          }}
        >
          <Paper sx={{ maxHeight: { lg: 620 }, overflowY: 'auto' }}>
            <List disablePadding>
              {trips.map((trip) => (
                <ListItemButton
                  key={`${trip.deviceId}-${trip.clientId}`}
                  onClick={() => setSelected(trip)}
                  selected={
                    selected?.clientId === trip.clientId && selected.deviceId === trip.deviceId
                  }
                  sx={{ borderBottom: 1, borderColor: 'divider' }}
                >
                  <ListItemText
                    primary={`${trip.deviceName ?? 'Removed vehicle'} · ${trip.driverName ?? 'No driver'}`}
                    secondary={`${clock(trip.startTime)} · tracked ${km(trip.trackedKm)} · odometer ${km(trip.odometerKm)}`}
                    slotProps={{ primary: { sx: { fontWeight: 650 } } }}
                  />
                  <Chip
                    color={dutyTripTone(trip)}
                    label={dutyTripLabel(trip)}
                    size="small"
                    variant="outlined"
                  />
                </ListItemButton>
              ))}
            </List>
          </Paper>
          {selected ? (
            <DutyTripPanel
              key={`${selected.deviceId}-${selected.clientId}`}
              admin={admin}
              client={client}
              onChanged={replace}
              trip={selected}
            />
          ) : (
            <Paper sx={{ p: 4, textAlign: 'center' }}>
              <Typography color="text.secondary">
                Pick a trip to see its readings and photos.
              </Typography>
            </Paper>
          )}
        </Box>
      )}
    </Stack>
  );
}

function DutyTripPanel({
  trip,
  client,
  admin,
  onChanged,
}: {
  trip: DutyTrip;
  client: TrackifyClient;
  admin: boolean;
  onChanged: (trip: DutyTrip) => void;
}) {
  const [photos, setPhotos] = useState<{ start?: string; end?: string }>();
  const [error, setError] = useState('');
  const [correcting, setCorrecting] = useState(false);

  useEffect(() => {
    let active = true;
    client
      .odometerPhotos(trip)
      .then((value) => {
        if (active) setPhotos(value);
      })
      .catch(() => {
        if (active) setPhotos({});
      });
    return () => {
      active = false;
    };
  }, [client, trip]);

  async function bill(source: 'tracked' | 'odometer') {
    setError('');
    try {
      onChanged(await client.setBilledKm(trip, source));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not save');
    }
  }

  return (
    <Paper sx={{ p: 2.5 }}>
      <Typography sx={{ fontWeight: 700 }}>
        {trip.deviceName} · {clock(trip.startTime)}
        {trip.endTime ? ` – ${clock(trip.endTime)}` : ''}
      </Typography>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 2, my: 2 }}>
        {[
          ['Tracked', km(trip.trackedKm)],
          ['Odometer', km(trip.odometerKm)],
          ['Gap', trip.gapKm === undefined ? '—' : `${trip.gapKm > 0 ? '+' : ''}${km(trip.gapKm)}`],
        ].map(([label, value]) => (
          <Box key={label}>
            <Typography color="text.secondary" variant="caption">
              {label}
            </Typography>
            <Typography variant="h6">{value}</Typography>
          </Box>
        ))}
      </Box>
      {trip.reviewReasons.length > 0 && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          {trip.reviewReasons.map((reason) => reviewLabels[reason]).join(' · ')}. Check both photos
          before this trip goes on a trip sheet.
        </Alert>
      )}
      <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 2 }}>
        {(['start', 'end'] as const).map((kind) => (
          <Box key={kind}>
            <Typography sx={{ fontWeight: 650, fontSize: 14 }}>
              {kind === 'start' ? 'Start' : 'End'} ·{' '}
              {km(kind === 'start' ? trip.startKm : trip.endKm).replace(' km', '')} km
            </Typography>
            {!photos ? (
              <CircularProgress size={20} />
            ) : photos[kind] ? (
              <Box
                alt={`${kind} odometer photo`}
                component="img"
                src={photos[kind]}
                sx={{ width: '100%', borderRadius: 1, border: '1px solid #E7EBF2', mt: 0.5 }}
              />
            ) : (
              <Typography color="text.secondary" variant="body2">
                No photo
              </Typography>
            )}
          </Box>
        ))}
      </Box>
      {trip.corrections?.map((correction) => (
        <Typography key={correction.at} color="text.secondary" variant="body2" sx={{ mt: 1 }}>
          {correction.field === 'startKm' ? 'Start' : 'End'} corrected {correction.from} →{' '}
          {correction.to} by {correction.by}: {correction.reason}
        </Typography>
      ))}
      {error && (
        <Alert severity="error" sx={{ mt: 2 }}>
          {error}
        </Alert>
      )}
      {admin && trip.status === 'completed' && (
        <Stack direction="row" spacing={1} sx={{ mt: 2, flexWrap: 'wrap', rowGap: 1 }}>
          <Button
            onClick={() => void bill('tracked')}
            variant={trip.billedKmSource === 'tracked' ? 'contained' : 'outlined'}
          >
            Bill tracked km
          </Button>
          <Button
            onClick={() => void bill('odometer')}
            variant={trip.billedKmSource === 'odometer' ? 'contained' : 'outlined'}
          >
            Bill odometer km
          </Button>
          <Button onClick={() => setCorrecting(true)}>Correct a reading</Button>
        </Stack>
      )}
      {correcting && (
        <CorrectDialog
          client={client}
          onClose={() => setCorrecting(false)}
          onSaved={(updated) => {
            setCorrecting(false);
            onChanged(updated);
          }}
          trip={trip}
        />
      )}
    </Paper>
  );
}

function CorrectDialog({
  trip,
  client,
  onClose,
  onSaved,
}: {
  trip: DutyTrip;
  client: TrackifyClient;
  onClose: () => void;
  onSaved: (trip: DutyTrip) => void;
}) {
  const [field, setField] = useState<'startKm' | 'endKm'>('endKm');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  async function save() {
    setError('');
    try {
      onSaved(await client.correctReading(trip, field, Number(value), reason.trim()));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save');
    }
  }

  return (
    <Dialog fullWidth maxWidth="xs" onClose={onClose} open>
      <DialogTitle>Correct a reading</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <TextField
            label="Reading"
            onChange={(e) => setField(e.target.value as typeof field)}
            select
            value={field}
          >
            <MenuItem value="startKm">Start ({trip.startKm} km)</MenuItem>
            <MenuItem value="endKm">End ({trip.endKm ?? '—'} km)</MenuItem>
          </TextField>
          <TextField
            label="Correct reading (km)"
            onChange={(e) => setValue(e.target.value.replace(/[^\d.]/g, ''))}
            value={value}
          />
          <TextField
            label="Reason"
            onChange={(e) => setReason(e.target.value)}
            placeholder="Typo; the photo shows 31,555"
            value={reason}
          />
          <Typography color="text.secondary" variant="body2">
            The original reading is kept with the trip.
          </Typography>
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          disabled={!value || reason.trim().length < 3}
          onClick={() => void save()}
          variant="contained"
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}

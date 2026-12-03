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
  FormControlLabel,
  LinearProgress,
  MenuItem,
  Paper,
  Stack,
  Switch,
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
  documentContentTypes,
  documentTypeLabels,
  maxDocumentBytes,
  type Device,
  type DocumentFile,
  type DocumentType,
  type FleetDocuments,
  type ReminderRules,
  type TrackifyClient,
  type VehicleDocument,
  type VehicleDocuments,
} from '@trackify/api-client';
import { FileText, History, ShieldAlert, Upload, Wrench } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { cellColors, cellFor, fleetSummary, parseDays, shortDate } from './documents-data';
import { Panel, PanelHead } from './panel';

const gridTypes: DocumentType[] = ['insurance', 'puc', 'permit', 'fitness', 'roadTax', 'rc'];
const ruleRows: Array<{ key: keyof ReminderRules; label: string }> = [
  { key: 'insurance', label: 'Insurance' },
  { key: 'puc', label: 'PUC' },
  { key: 'permit', label: 'Permit' },
  { key: 'fitness', label: 'Fitness' },
  { key: 'roadTax', label: 'Road tax' },
  { key: 'service', label: 'Service' },
];

function errorText(reason: unknown, fallback: string) {
  return reason instanceof Error ? reason.message : fallback;
}

async function openFile(client: TrackifyClient, deviceId: string, key: string, name?: string) {
  const tab = window.open('', '_blank');
  try {
    const { url } = await client.vehicleFileUrl(deviceId, key, name);
    if (tab) tab.location.href = url;
    else window.location.href = url;
  } catch (reason) {
    tab?.close();
    window.alert(errorText(reason, 'The file could not be opened'));
  }
}

/** Every vehicle's papers, what needs renewing next, and the reminder rules. */
export function DocumentsPage({
  client,
  admin,
  onOpenVehicle,
}: {
  client: TrackifyClient;
  admin: boolean;
  onOpenVehicle: (deviceId: string) => void;
}) {
  const [fleet, setFleet] = useState<FleetDocuments>();
  const [error, setError] = useState('');

  useEffect(() => {
    client
      .fleetDocuments()
      .then(setFleet)
      .catch((reason: unknown) => setError(errorText(reason, 'Documents unavailable')));
  }, [client]);

  const totals = fleet ? fleetSummary(fleet) : undefined;
  return (
    <Stack spacing={3}>
      <Box>
        <Typography variant="h4">Documents and renewals</Typography>
        <Typography color="text.secondary" sx={{ mt: 0.5 }}>
          Every vehicle&apos;s papers and what needs renewing next. Reminders go out at 9:00 AM.
        </Typography>
      </Box>
      {error && <Alert severity="error">{error}</Alert>}
      {!fleet && !error && <LinearProgress />}
      {totals && (
        <Box
          sx={{
            display: 'grid',
            gridTemplateColumns: { xs: '1fr 1fr', md: 'repeat(4, 1fr)' },
            gap: 2,
          }}
        >
          {[
            ['Expired', totals.expired, '#B42318'],
            ['Due in 7 days', totals.within7, '#B54708'],
            ['Due in 30 days', totals.within30, '#B54708'],
            ['Not uploaded', totals.missing, '#475467'],
          ].map(([label, value, color]) => (
            <Paper key={label as string} sx={{ p: 2 }}>
              <Typography color="text.secondary" variant="caption">
                {label}
              </Typography>
              <Typography variant="h5" sx={{ color: value ? (color as string) : undefined }}>
                {value}
              </Typography>
            </Paper>
          ))}
        </Box>
      )}
      {fleet && (
        <TableContainer component={Paper}>
          <Table size="small">
            <TableHead>
              <TableRow>
                <TableCell>Vehicle</TableCell>
                {gridTypes.map((type) => (
                  <TableCell key={type}>
                    {documentTypeLabels[type].replace(/ \(.*\)$/, '')}
                  </TableCell>
                ))}
              </TableRow>
            </TableHead>
            <TableBody>
              {fleet.vehicles.map((vehicle) => (
                <TableRow
                  key={vehicle.deviceId}
                  hover
                  onClick={() => onOpenVehicle(vehicle.deviceId)}
                  sx={{ cursor: 'pointer' }}
                >
                  <TableCell>
                    <Typography sx={{ fontWeight: 650 }}>
                      {vehicle.name ?? vehicle.deviceId}
                    </Typography>
                    {!vehicle.roadLegal && (
                      <Chip color="error" label="Not road-legal" size="small" sx={{ mt: 0.5 }} />
                    )}
                  </TableCell>
                  {gridTypes.map((type) => {
                    const cell = cellFor(
                      vehicle.documents.find((document) => document.type === type),
                      vehicle.applies.includes(type),
                      fleet.today,
                    );
                    const colors = cellColors[cell.state];
                    return (
                      <TableCell key={type}>
                        <Box
                          component="span"
                          sx={{
                            px: 1,
                            py: 0.25,
                            borderRadius: 1,
                            fontSize: 12.5,
                            fontWeight: 600,
                            color: colors.fg,
                            bgcolor: colors.bg,
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {cell.label}
                        </Box>
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
              {!fleet.vehicles.length && (
                <TableRow>
                  <TableCell colSpan={gridTypes.length + 1}>No vehicles yet.</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </TableContainer>
      )}
      <ReminderRulesPanel client={client} admin={admin} />
    </Stack>
  );
}

function ReminderRulesPanel({ client, admin }: { client: TrackifyClient; admin: boolean }) {
  const [rules, setRules] = useState<ReminderRules>();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();

  useEffect(() => {
    client
      .reminderRules()
      .then((value) => {
        setRules(value);
        setDraft(
          Object.fromEntries(ruleRows.map(({ key }) => [key, (value[key] as number[]).join(', ')])),
        );
      })
      .catch(() => undefined);
  }, [client]);

  async function save() {
    const changes: Partial<ReminderRules> = {};
    for (const { key, label } of ruleRows) {
      const days = parseDays(draft[key] ?? '');
      if (!days) {
        setMessage({ ok: false, text: `${label}: use up to 6 numbers from 1 to 365.` });
        return;
      }
      (changes as Record<string, number[]>)[key] = days;
    }
    try {
      setRules(await client.saveReminderRules(changes));
      setMessage({ ok: true, text: 'Saved. New rules apply from the next reminder.' });
    } catch (reason) {
      setMessage({ ok: false, text: errorText(reason, 'Could not save') });
    }
  }

  if (!rules) return null;
  return (
    <Panel>
      <PanelHead title="Reminder rules" caption="Days before expiry; then every day once expired" />
      <Stack spacing={1.5} sx={{ p: 2, pt: 0 }}>
        {ruleRows.map(({ key, label }) => (
          <Stack key={key} direction="row" spacing={2} sx={{ alignItems: 'center' }}>
            <Typography sx={{ width: 110, fontWeight: 600 }}>{label}</Typography>
            <TextField
              disabled={!admin}
              onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
              size="small"
              sx={{ width: 220 }}
              value={draft[key] ?? ''}
            />
            <Typography color="text.secondary" variant="body2">
              days before{key === 'service' ? `, or ${rules.serviceKmBefore} km` : ''}
            </Typography>
          </Stack>
        ))}
        <Typography color="text.secondary" variant="body2">
          Administrators are told in the app; drivers are told about PUC and service.
        </Typography>
        {message && <Alert severity={message.ok ? 'success' : 'error'}>{message.text}</Alert>}
        {admin && (
          <Box>
            <Button onClick={() => void save()} variant="contained">
              Save rules
            </Button>
          </Box>
        )}
      </Stack>
    </Panel>
  );
}

/** The vehicle page's documents and service card (board C). */
export function VehicleDocumentsPanel({
  client,
  device,
  admin,
  onChanged,
}: {
  client: TrackifyClient;
  device: Device;
  admin: boolean;
  /** Called after a change, so the vehicle's road-legal badge can refresh. */
  onChanged?: () => void;
}) {
  const [data, setData] = useState<VehicleDocuments>();
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<{ type: DocumentType; current?: VehicleDocument }>();
  const [history, setHistory] = useState<DocumentType>();
  const [serviceOpen, setServiceOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);

  const load = useCallback(() => {
    client
      .vehicleDocuments(device.deviceId)
      .then(setData)
      .catch((reason: unknown) => setError(errorText(reason, 'Documents unavailable')));
  }, [client, device.deviceId]);

  useEffect(load, [load]);

  const changed = () => {
    load();
    onChanged?.();
  };

  return (
    <Panel>
      <PanelHead
        icon={<FileText size={18} />}
        title="Documents and service"
        caption={
          data
            ? data.roadLegal
              ? 'Papers on file and what needs renewing'
              : `Not road-legal: ${data.reasons.map((type) => documentTypeLabels[type]).join(', ')} expired`
            : undefined
        }
      />
      <Box sx={{ px: 2, pb: 2 }}>
        {error && <Alert severity="error">{error}</Alert>}
        {!data && !error && <CircularProgress size={22} />}
        {data && (
          <Stack spacing={1}>
            {!data.roadLegal && (
              <Alert icon={<ShieldAlert size={20} />} severity="error">
                The driver is warned at shift start until a renewal is uploaded.
              </Alert>
            )}
            {data.applies.map((type) => {
              const document = data.documents.find((item) => item.type === type);
              const cell = cellFor(document, true, data.today);
              const colors = cellColors[cell.state];
              return (
                <Stack
                  key={type}
                  direction="row"
                  spacing={1}
                  sx={{ alignItems: 'center', py: 0.75, borderBottom: '1px solid #F0F2F6' }}
                >
                  <Box sx={{ flex: 1, minWidth: 0 }}>
                    <Typography sx={{ fontWeight: 650, fontSize: 14 }}>
                      {documentTypeLabels[type]}
                    </Typography>
                    <Typography sx={{ fontSize: 12.5, color: colors.fg }}>
                      {cell.label}
                      {document?.number ? ` · ${document.number}` : ''}
                    </Typography>
                  </Box>
                  {document?.fileKey && (
                    <Button
                      onClick={() =>
                        void openFile(client, device.deviceId, document.fileKey!, document.fileName)
                      }
                      size="small"
                    >
                      View
                    </Button>
                  )}
                  {document && (
                    <Button onClick={() => setHistory(type)} size="small" sx={{ minWidth: 0 }}>
                      <History size={16} />
                    </Button>
                  )}
                  {admin && (
                    <Button
                      onClick={() => setEditing({ type, current: document })}
                      size="small"
                      startIcon={<Upload size={15} />}
                      variant={
                        cell.state === 'expired' || cell.state === 'soon' ? 'contained' : 'outlined'
                      }
                    >
                      {document ? 'Renew' : 'Upload'}
                    </Button>
                  )}
                </Stack>
              );
            })}
            <Stack direction="row" sx={{ alignItems: 'center', pt: 1.5 }} spacing={1}>
              <Wrench size={16} />
              <Typography sx={{ fontWeight: 700, flex: 1 }}>Service</Typography>
              {admin && (
                <>
                  <Button onClick={() => setPlanOpen(true)} size="small">
                    Next service
                  </Button>
                  <Button onClick={() => setServiceOpen(true)} size="small" variant="outlined">
                    Log a service
                  </Button>
                </>
              )}
            </Stack>
            <Typography color="text.secondary" variant="body2">
              {data.servicePlan
                ? `Next: ${[
                    data.servicePlan.nextDueDate && shortDate(data.servicePlan.nextDueDate),
                    data.servicePlan.nextDueKm !== undefined &&
                      `at ${data.servicePlan.nextDueKm.toLocaleString('en-IN')} km`,
                  ]
                    .filter(Boolean)
                    .join(' or ')}, whichever comes first`
                : 'No next service set.'}
            </Typography>
            {data.services.slice(0, 5).map((service) => (
              <Stack
                key={service.serviceId}
                direction="row"
                spacing={1}
                sx={{ alignItems: 'center' }}
              >
                <Typography variant="body2" sx={{ flex: 1 }}>
                  {shortDate(service.date)} · {service.work}
                  {service.garage ? ` · ${service.garage}` : ''}
                  {service.cost !== undefined ? ` · ₹${service.cost.toLocaleString('en-IN')}` : ''}
                </Typography>
                {service.invoiceKey && (
                  <Button
                    onClick={() =>
                      void openFile(
                        client,
                        device.deviceId,
                        service.invoiceKey!,
                        service.invoiceName,
                      )
                    }
                    size="small"
                  >
                    Invoice
                  </Button>
                )}
              </Stack>
            ))}
          </Stack>
        )}
      </Box>
      {editing && (
        <DocumentDialog
          client={client}
          deviceId={device.deviceId}
          type={editing.type}
          current={editing.current}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            changed();
          }}
        />
      )}
      {history && (
        <HistoryDialog
          client={client}
          deviceId={device.deviceId}
          type={history}
          onClose={() => setHistory(undefined)}
        />
      )}
      {serviceOpen && (
        <ServiceDialog
          client={client}
          deviceId={device.deviceId}
          today={data?.today}
          onClose={() => setServiceOpen(false)}
          onSaved={() => {
            setServiceOpen(false);
            changed();
          }}
        />
      )}
      {planOpen && (
        <PlanDialog
          client={client}
          deviceId={device.deviceId}
          current={data?.servicePlan}
          onClose={() => setPlanOpen(false)}
          onSaved={() => {
            setPlanOpen(false);
            changed();
          }}
        />
      )}
    </Panel>
  );
}

function FilePicker({ file, onFile }: { file?: File; onFile: (file?: File) => void }) {
  const [problem, setProblem] = useState('');
  return (
    <Box>
      <Button component="label" startIcon={<Upload size={16} />} variant="outlined">
        {file ? file.name : 'Choose PDF or photo'}
        <input
          accept={documentContentTypes.join(',')}
          hidden
          onChange={(event) => {
            const chosen = event.target.files?.[0];
            if (!chosen) return;
            if (!(documentContentTypes as readonly string[]).includes(chosen.type)) {
              setProblem('Only PDF, JPG and PNG files are accepted.');
              onFile(undefined);
            } else if (chosen.size > maxDocumentBytes) {
              setProblem('Files must be under 10 MB.');
              onFile(undefined);
            } else {
              setProblem('');
              onFile(chosen);
            }
          }}
          type="file"
        />
      </Button>
      {problem && (
        <Typography color="error" variant="body2" sx={{ mt: 0.5 }}>
          {problem}
        </Typography>
      )}
    </Box>
  );
}

function DocumentDialog({
  client,
  deviceId,
  type,
  current,
  onClose,
  onSaved,
}: {
  client: TrackifyClient;
  deviceId: string;
  type: DocumentType;
  current?: VehicleDocument;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [file, setFile] = useState<File>();
  const [number, setNumber] = useState(current?.number ?? '');
  const [issuer, setIssuer] = useState(current?.issuer ?? '');
  const [validFrom, setValidFrom] = useState('');
  const [validUntil, setValidUntil] = useState('');
  const [lifetime, setLifetime] = useState(current?.lifetime ?? false);
  const [premium, setPremium] = useState('');
  const [cover, setCover] = useState<'' | 'comprehensive' | 'thirdParty'>(current?.cover ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [olderWarning, setOlderWarning] = useState(false);
  const canBeLifetime = type === 'rc' || type === 'roadTax';

  async function save(replaceNewer = false) {
    setError('');
    if (!lifetime && !validUntil) {
      setError('Valid until is required.');
      return;
    }
    setBusy(true);
    try {
      const fileKey = file ? await client.uploadVehicleFile(deviceId, file) : undefined;
      await client.saveDocument(deviceId, {
        type,
        number: number.trim() || undefined,
        issuer: issuer.trim() || undefined,
        validFrom: validFrom || undefined,
        validUntil: lifetime ? undefined : validUntil,
        lifetime: lifetime || undefined,
        fileKey,
        fileName: file?.name,
        premium: premium ? Number(premium) : undefined,
        cover: cover || undefined,
        replaceNewer,
      });
      onSaved();
    } catch (reason) {
      const text = errorText(reason, 'Could not save');
      if (text.includes('newer document')) setOlderWarning(true);
      setError(text);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog fullWidth maxWidth="sm" onClose={onClose} open>
      <DialogTitle>
        {current ? 'Upload renewal' : 'Upload'} · {documentTypeLabels[type]}
      </DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <FilePicker file={file} onFile={setFile} />
          {current?.fileKey && !file && (
            <Typography color="text.secondary" variant="body2">
              Leave empty to keep the file already on record.
            </Typography>
          )}
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              fullWidth
              label="Number"
              onChange={(e) => setNumber(e.target.value)}
              value={number}
            />
            <TextField
              fullWidth
              label="Issued by"
              onChange={(e) => setIssuer(e.target.value)}
              value={issuer}
            />
          </Stack>
          {canBeLifetime && (
            <FormControlLabel
              control={
                <Switch checked={lifetime} onChange={(e) => setLifetime(e.target.checked)} />
              }
              label="Valid for the vehicle's lifetime"
            />
          )}
          {!lifetime && (
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
              <TextField
                fullWidth
                label="Valid from"
                onChange={(e) => setValidFrom(e.target.value)}
                slotProps={{ inputLabel: { shrink: true } }}
                type="date"
                value={validFrom}
              />
              <TextField
                fullWidth
                label="Valid until *"
                onChange={(e) => setValidUntil(e.target.value)}
                slotProps={{ inputLabel: { shrink: true } }}
                type="date"
                value={validUntil}
              />
            </Stack>
          )}
          {type === 'insurance' && (
            <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
              <TextField
                fullWidth
                label="Premium (₹)"
                onChange={(e) => setPremium(e.target.value.replace(/[^\d.]/g, ''))}
                value={premium}
              />
              <TextField
                fullWidth
                label="Cover"
                onChange={(e) => setCover(e.target.value as typeof cover)}
                select
                value={cover}
              >
                <MenuItem value="">Not set</MenuItem>
                <MenuItem value="comprehensive">Comprehensive</MenuItem>
                <MenuItem value="thirdParty">Third party</MenuItem>
              </TextField>
            </Stack>
          )}
          <Typography color="text.secondary" variant="body2">
            The old document is kept in this document&apos;s history.
          </Typography>
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        {olderWarning && (
          <Button color="warning" disabled={busy} onClick={() => void save(true)}>
            Replace anyway
          </Button>
        )}
        <Button disabled={busy} onClick={() => void save()} variant="contained">
          {busy ? 'Saving…' : 'Save'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function HistoryDialog({
  client,
  deviceId,
  type,
  onClose,
}: {
  client: TrackifyClient;
  deviceId: string;
  type: DocumentType;
  onClose: () => void;
}) {
  const [items, setItems] = useState<DocumentFile[]>();
  useEffect(() => {
    client
      .documentHistory(deviceId, type)
      .then((result) => setItems(result.items))
      .catch(() => setItems([]));
  }, [client, deviceId, type]);
  return (
    <Dialog fullWidth maxWidth="sm" onClose={onClose} open>
      <DialogTitle>History · {documentTypeLabels[type]}</DialogTitle>
      <DialogContent>
        {!items ? (
          <CircularProgress size={22} />
        ) : (
          <Stack spacing={1}>
            {items.map((item) => (
              <Stack key={item.fileId} direction="row" spacing={1} sx={{ alignItems: 'center' }}>
                <Typography variant="body2" sx={{ flex: 1 }}>
                  {new Date(item.uploadedAt).toLocaleDateString('en-IN')} · {item.uploadedBy} ·{' '}
                  {item.lifetime
                    ? 'Lifetime'
                    : item.validUntil
                      ? `until ${shortDate(item.validUntil)}`
                      : ''}
                </Typography>
                {item.fileKey && (
                  <Button
                    onClick={() => void openFile(client, deviceId, item.fileKey!, item.fileName)}
                    size="small"
                  >
                    View
                  </Button>
                )}
              </Stack>
            ))}
            {!items.length && <Typography color="text.secondary">No uploads yet.</Typography>}
          </Stack>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Close</Button>
      </DialogActions>
    </Dialog>
  );
}

function ServiceDialog({
  client,
  deviceId,
  today,
  onClose,
  onSaved,
}: {
  client: TrackifyClient;
  deviceId: string;
  today?: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [date, setDate] = useState(today ?? '');
  const [work, setWork] = useState('');
  const [garage, setGarage] = useState('');
  const [cost, setCost] = useState('');
  const [odometer, setOdometer] = useState('');
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function save() {
    setBusy(true);
    setError('');
    try {
      const invoiceKey = file ? await client.uploadVehicleFile(deviceId, file) : undefined;
      await client.addService(deviceId, {
        date,
        work: work.trim(),
        garage: garage.trim() || undefined,
        cost: cost ? Number(cost) : undefined,
        odometerKm: odometer ? Number(odometer) : undefined,
        invoiceKey,
        invoiceName: file?.name,
      });
      onSaved();
    } catch (reason) {
      setError(errorText(reason, 'Could not save'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog fullWidth maxWidth="sm" onClose={onClose} open>
      <DialogTitle>Log a service</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <TextField
            label="Date"
            onChange={(e) => setDate(e.target.value)}
            slotProps={{ inputLabel: { shrink: true }, htmlInput: { max: today } }}
            type="date"
            value={date}
          />
          <TextField label="Work done" onChange={(e) => setWork(e.target.value)} value={work} />
          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2}>
            <TextField
              fullWidth
              label="Garage"
              onChange={(e) => setGarage(e.target.value)}
              value={garage}
            />
            <TextField
              fullWidth
              label="Cost (₹)"
              onChange={(e) => setCost(e.target.value.replace(/[^\d.]/g, ''))}
              value={cost}
            />
            <TextField
              fullWidth
              label="Odometer (km)"
              onChange={(e) => setOdometer(e.target.value.replace(/\D/g, ''))}
              value={odometer}
            />
          </Stack>
          <FilePicker file={file} onFile={setFile} />
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button
          disabled={busy || !date || !work.trim()}
          onClick={() => void save()}
          variant="contained"
        >
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function PlanDialog({
  client,
  deviceId,
  current,
  onClose,
  onSaved,
}: {
  client: TrackifyClient;
  deviceId: string;
  current?: { nextDueDate?: string; nextDueKm?: number };
  onClose: () => void;
  onSaved: () => void;
}) {
  const [date, setDate] = useState(current?.nextDueDate ?? '');
  const [km, setKm] = useState(current?.nextDueKm !== undefined ? String(current.nextDueKm) : '');
  const [error, setError] = useState('');

  async function save() {
    setError('');
    try {
      await client.saveServicePlan(deviceId, {
        nextDueDate: date || undefined,
        nextDueKm: km ? Number(km) : undefined,
      });
      onSaved();
    } catch (reason) {
      setError(errorText(reason, 'Could not save'));
    }
  }

  return (
    <Dialog fullWidth maxWidth="xs" onClose={onClose} open>
      <DialogTitle>Next service</DialogTitle>
      <DialogContent>
        <Stack spacing={2} sx={{ pt: 1 }}>
          <TextField
            label="By date"
            onChange={(e) => setDate(e.target.value)}
            slotProps={{ inputLabel: { shrink: true } }}
            type="date"
            value={date}
          />
          <TextField
            label="Or at odometer (km)"
            onChange={(e) => setKm(e.target.value.replace(/\D/g, ''))}
            value={km}
          />
          <Typography color="text.secondary" variant="body2">
            Whichever comes first. The km check uses the vehicle&apos;s tracked distance.
          </Typography>
          {error && <Alert severity="error">{error}</Alert>}
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button disabled={!date && !km} onClick={() => void save()} variant="contained">
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}

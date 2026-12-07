import React, { useId, useState } from 'react';
import type { DeviceClass, HostRecord } from '@shared/types';
import { deviceClassLabel } from '../../utils/format';
import { FieldLabel, fieldStyle, SectionTitle, sectionStyle } from './shared';

const DEVICE_CLASSES: DeviceClass[] = [
  'router',
  'switch',
  'server',
  'windows',
  'apple',
  'linux',
  'mobile',
  'iot',
  'printer',
  'camera',
  'media',
  'nas',
  'vm',
  'vpn',
  'cloud',
  'unknown',
];

const textClass = 'w-full h-8 px-2 rounded border text-xs';

/**
 * Alias, device class, tags and notes. Render it with key={host.id}: the fields are seeded from the host once,
 * so live telemetry updates never overwrite what the user is typing, and opening another device starts fresh.
 */
export const AnnotationPanel: React.FC<{ host: HostRecord }> = ({ host }) => {
  const [alias, setAlias] = useState(host.alias || '');
  const [notes, setNotes] = useState(host.notes || '');
  const [tagsInput, setTagsInput] = useState(host.tags.join(', '));
  const [deviceClass, setDeviceClass] = useState<DeviceClass>(host.deviceClass);
  const ids = useId();

  const saveMetadata = () => {
    void window.orb.updateHost(host.id, {
      alias: alias.trim() || undefined,
      notes: notes.trim() || undefined,
      deviceClass,
      tags: tagsInput
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    });
  };

  return (
    <div className="rounded-xl border p-3 space-y-2.5 text-xs" style={sectionStyle}>
      <SectionTitle>Annotation & Classification</SectionTitle>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <FieldLabel htmlFor={`${ids}-alias`}>Custom Alias</FieldLabel>
          <input
            id={`${ids}-alias`}
            value={alias}
            onChange={(e) => setAlias(e.target.value)}
            onBlur={saveMetadata}
            placeholder="Friendly name"
            className={textClass}
            style={fieldStyle}
          />
        </div>
        <div>
          <FieldLabel htmlFor={`${ids}-class`}>Device Class</FieldLabel>
          <select
            id={`${ids}-class`}
            value={deviceClass}
            onChange={(e) => {
              const next = e.target.value as DeviceClass;
              setDeviceClass(next);
              void window.orb.updateHost(host.id, { deviceClass: next });
            }}
            className={textClass}
            style={fieldStyle}
          >
            {DEVICE_CLASSES.map((dc) => (
              <option key={dc} value={dc}>
                {deviceClassLabel(dc)}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div>
        <FieldLabel htmlFor={`${ids}-tags`}>Tags (comma separated)</FieldLabel>
        <input
          id={`${ids}-tags`}
          value={tagsInput}
          onChange={(e) => setTagsInput(e.target.value)}
          onBlur={saveMetadata}
          placeholder="infra, critical, rack-a"
          className={textClass}
          style={fieldStyle}
        />
      </div>
      <div>
        <FieldLabel htmlFor={`${ids}-notes`}>Operator Notes</FieldLabel>
        <textarea
          id={`${ids}-notes`}
          rows={2}
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          onBlur={saveMetadata}
          placeholder="Switch port, rack location, owner…"
          className="w-full p-2 rounded border text-xs resize-none"
          style={fieldStyle}
        />
      </div>
    </div>
  );
};

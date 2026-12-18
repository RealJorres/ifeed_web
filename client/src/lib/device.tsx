import { createContext, useContext, useState, type ReactNode } from 'react';
import { useDevices } from '../api/hooks.ts';

const STORAGE_KEY = 'ifeed.deviceId';

function readStored(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

const SelectionContext = createContext<{ selectedId: string | null; select: (id: string) => void }>({
  selectedId: null,
  select: () => {},
});

export function DeviceSelectionProvider({ children }: { children: ReactNode }) {
  const [selectedId, setSelectedId] = useState(readStored);
  const select = (id: string) => {
    setSelectedId(id);
    try {
      localStorage.setItem(STORAGE_KEY, id);
    } catch {
    }
  };
  return <SelectionContext value={{ selectedId, select }}>{children}</SelectionContext>;
}

export function useCurrentDevice() {
  const query = useDevices();
  const { selectedId, select } = useContext(SelectionContext);
  const devices = query.data?.devices ?? [];
  const device = devices.find((d) => d.deviceId === selectedId) ?? devices[0];
  const clockOffsetMs = query.data ? Date.parse(query.data.serverTime) - query.dataUpdatedAt : 0;
  return { query, devices, device, select, clockOffsetMs };
}

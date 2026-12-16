import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Section,
  Archive,
  TimelineEvent,
  Member,
  MediaItem,
  WallPost,
  Album
} from '../../types';
import {
  Sparkles,
  Rocket,
  History,
  Monitor,
  Tablet,
  Smartphone,
  ExternalLink,
  Save,
  RotateCcw,
  Palette,
  KeyRound,
  Eye,
  EyeOff,
  ChevronUp,
  ChevronDown,
  ArrowLeft,
  Layout,
  Plus,
  Edit3,
  SlidersHorizontal,
  ShieldCheck
} from 'lucide-react';
import { SectionSettingsPanel } from './SectionSettingsPanel';
import { DeployModal } from './DeployModal';
import { RevisionsModal } from './RevisionsModal';
import { AccessHistoryModal } from './AccessHistoryModal';
import { ArchivePublicView } from '../archive/ArchivePublicView';
import { AttributionFooter } from '../AttributionFooter';
import { ArchiveLimitsPanel } from '../common/ArchiveLimitsNote';
import { PLATFORM_CONFIG } from '../../config/platform';

interface ArchiveEditorProps {
  initialArchive: Archive;
  initialSections: Section[];
  initialTimeline: TimelineEvent[];
  initialMembers: Member[];
  initialMedia: MediaItem[];
  initialWall: WallPost[];
  initialAlbums?: Album[];
  ownerToken?: string;
  onExitToPlatform: () => void;
}

export const ArchiveEditor: React.FC<ArchiveEditorProps> = ({
  initialArchive,
  initialSections,
  initialTimeline,
  initialMembers,
  initialMedia,
  initialWall,
  initialAlbums = [],
  ownerToken,
  onExitToPlatform
}) => {
  // Live State
  const [archive, setArchive] = useState<Archive>(initialArchive);
  const [sections, setSections] = useState<Section[]>(initialSections);
  const [timeline, setTimeline] = useState<TimelineEvent[]>(initialTimeline);
  const [members, setMembers] = useState<Member[]>(initialMembers);
  const [media, setMedia] = useState<MediaItem[]>(initialMedia);
  const [wall, setWall] = useState<WallPost[]>(initialWall);
  const [albums, setAlbums] = useState<Album[]>(initialAlbums);

  // Active section or settings tab in right inspector
  const [activeTab, setActiveTab] = useState<string>(() => initialSections[0]?.id || 'theme');

  // Mobile / Tablet studio view mode
  const [mobileStudioTab, setMobileStudioTab] = useState<'preview' | 'inspector' | 'sections'>('preview');

  // Viewport mode
  const [viewport, setViewport] = useState<'desktop' | 'tablet' | 'mobile'>(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches ? 'mobile' : 'desktop'
  );

  // Modals
  const [isDeployModalOpen, setIsDeployModalOpen] = useState(false);
  const [isRevisionsModalOpen, setIsRevisionsModalOpen] = useState(false);
  const [isAccessHistoryModalOpen, setIsAccessHistoryModalOpen] = useState(false);

  // Save states
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error'>('saved');
  const [saveError, setSaveError] = useState('');
  const [saveNotice, setSaveNotice] = useState('');
  const [retryCount, setRetryCount] = useState(0);
  const didMountAutosave = useRef(false);
  const retrySaveRef = useRef<null | (() => Promise<void>)>(null);
  // The durable-state version this editor's changes are based on. Sent with
  // every settings save; the server rejects saves based on an older copy so a
  // stale full-object write (second tab, restored on-device draft) cannot
  // silently overwrite fields the user never saw.
  const baseUpdatedAtRef = useRef<string | undefined>(archive.saveVersion);
  // Latest-state ref + in-flight serialization for the settings autosave: a
  // second autosave that becomes due while an earlier one is still saving
  // must wait and then send the NEWEST state against the NEWEST base version.
  // Firing it concurrently would send a stale baseVersion and surface a
  // spurious "edited elsewhere" conflict to a user editing alone.
  const latestArchiveRef = useRef(archive);
  latestArchiveRef.current = archive;
  const saveInFlightRef = useRef(false);
  const queuedSaveRef = useRef(false);
  // Cross-flow exclusion: ANY save that carries baseVersion (settings autosave,
  // access-PIN change) runs inside this queue, so two base-carrying saves from
  // this editor can never overlap and self-conflict. Per-action intent is kept:
  // each enqueued unit sends its own payload against the freshest base version.
  const baseSaveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const enqueueBaseSave = <T,>(unit: () => Promise<T>): Promise<T> => {
    const run = baseSaveQueueRef.current.then(unit, unit);
    baseSaveQueueRef.current = run.then(() => undefined, () => undefined);
    return run;
  };
  const archiveDraftKey = `oncehere-unsaved-${initialArchive.id}`;

  const responseError = async (response: Response, fallback: string) => {
    const data = await response.json().catch(() => ({}));
    return data.error || fallback;
  };

  const runRetry = useCallback(async () => {
    const retry = retrySaveRef.current;
    if (!retry) return;
    setSaveStatus('saving');
    setSaveError('');
    setRetryCount((count) => count + 1);
    try {
      await retry();
      retrySaveRef.current = null;
      setSaveStatus('saved');
      localStorage.removeItem(archiveDraftKey);
    } catch (error) {
      setSaveStatus('error');
      setSaveError(error instanceof Error ? error.message : 'The save still failed. Your changes remain on this screen.');
    }
  }, [archiveDraftKey]);

  const saveWithRetry = async (operation: () => Promise<void>) => {
    retrySaveRef.current = operation;
    setSaveStatus('saving');
    setSaveError('');
    try {
      await operation();
      retrySaveRef.current = null;
      setSaveStatus('saved');
    } catch (error) {
      setSaveStatus('error');
      setSaveError(error instanceof Error ? error.message : 'The change could not be saved.');
      throw error;
    }
  };

  useEffect(() => {
    try {
      const stored = localStorage.getItem(archiveDraftKey);
      if (!stored) return;
      const recovered = JSON.parse(stored) as {
        archive?: Archive;
        sections?: Section[];
        timeline?: TimelineEvent[];
        members?: Member[];
        media?: MediaItem[];
        wall?: WallPost[];
        albums?: Album[];
      };
      if (recovered.archive && window.confirm('OnceHere found archive settings that were not confirmed as saved. Restore them on this device?')) {
        // The draft carries the version it was edited from. Adopt it as the
        // save base so the server can reject the restore if the archive moved
        // since, instead of silently overwriting the newer saved state.
        baseUpdatedAtRef.current = recovered.archive.saveVersion;
        setArchive((current) => ({ ...current, ...recovered.archive, id: current.id }));
        if (Array.isArray(recovered.sections)) setSections(recovered.sections);
        if (Array.isArray(recovered.timeline)) setTimeline(recovered.timeline);
        if (Array.isArray(recovered.members)) setMembers(recovered.members);
        if (Array.isArray(recovered.media)) setMedia(recovered.media);
        if (Array.isArray(recovered.wall)) setWall(recovered.wall);
        if (Array.isArray(recovered.albums)) setAlbums(recovered.albums);
      }
    } catch {
      localStorage.removeItem(archiveDraftKey);
    }
  }, [archiveDraftKey]);

  useEffect(() => {
    if (!didMountAutosave.current || saveStatus === 'saved') return;
    try {
      localStorage.setItem(archiveDraftKey, JSON.stringify({
        archive,
        sections,
        timeline,
        members,
        media,
        wall,
        albums,
        savedAt: new Date().toISOString()
      }));
    } catch {
      // The server remains the source of truth; device recovery is best effort.
    }
  }, [albums, archive, archiveDraftKey, media, members, saveStatus, sections, timeline, wall]);

  useEffect(() => {
    const warnBeforeRefresh = (event: BeforeUnloadEvent) => {
      if (saveStatus === 'saved') return;
      event.preventDefault();
      event.returnValue = '';
    };
    const retryWhenOnline = () => { if (saveStatus === 'error') void runRetry(); };
    window.addEventListener('beforeunload', warnBeforeRefresh);
    window.addEventListener('online', retryWhenOnline);
    return () => {
      window.removeEventListener('beforeunload', warnBeforeRefresh);
      window.removeEventListener('online', retryWhenOnline);
    };
  }, [runRetry, saveStatus]);

  // Debounced Autosave to backend
  useEffect(() => {
    if (!didMountAutosave.current) {
      didMountAutosave.current = true;
      return;
    }
    setSaveStatus('saving');
    const saveArchive = async () => {
      // Serialize: never overlap settings saves from this editor. If one is in
      // flight, remember that newer edits exist and save them right after.
      if (saveInFlightRef.current) { queuedSaveRef.current = true; return; }
      saveInFlightRef.current = true;
      setSaveStatus('saving');
      let succeeded = false;
      try {
        const latest = latestArchiveRef.current;
        // The whole fetch + response-token handoff runs inside the exclusive
        // queue: the base version must already be advanced before the NEXT
        // queued save builds its body, or that save self-conflicts.
        await enqueueBaseSave(async () => {
          const res = await fetch(`/api/archives/${latest.id}`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${ownerToken || ''}`
            },
            body: JSON.stringify({ ...latest, baseVersion: baseUpdatedAtRef.current })
          });
          if (!res.ok) throw new Error(await responseError(res, 'Archive settings could not be saved.'));
          const savedBody = await res.json().catch(() => null);
          if (savedBody?.archive?.saveVersion) baseUpdatedAtRef.current = savedBody.archive.saveVersion;
        });
        succeeded = true;
        retrySaveRef.current = null;
        setSaveError('');
        setSaveStatus('saved');
        localStorage.removeItem(archiveDraftKey);
      } catch (error) {
        retrySaveRef.current = saveArchive;
        setSaveError(error instanceof Error ? error.message : 'Archive settings could not be saved.');
        setSaveStatus('error');
      } finally {
        saveInFlightRef.current = false;
        // Flush edits that arrived while this save was in flight, now against
        // the fresh base version. Only after success: on failure the error
        // state and retry path own the next attempt.
        if (succeeded && queuedSaveRef.current) {
          queuedSaveRef.current = false;
          void saveArchive();
        } else if (!succeeded) {
          queuedSaveRef.current = false;
        }
      }
    };
    retrySaveRef.current = saveArchive;
    const timer = setTimeout(() => { void saveArchive(); }, 500);

    return () => clearTimeout(timer);
  }, [archive, archiveDraftKey, ownerToken]);

  const handleUpdateSections = async (updated: Section[]) => {
    setSections(updated);
    const saveSections = async () => {
      setSaveStatus('saving');
      try {
        const response = await fetch(`/api/archives/${archive.id}/sections`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerToken || ''}`
          },
          body: JSON.stringify({ sections: updated })
        });
        if (!response.ok) throw new Error(await responseError(response, 'Section save failed.'));
        retrySaveRef.current = null;
        setSaveError('');
        setSaveStatus('saved');
      } catch (error) {
        retrySaveRef.current = saveSections;
        setSaveError(error instanceof Error ? error.message : 'Section save failed.');
        setSaveStatus('error');
        throw error;
      }
    };
    retrySaveRef.current = saveSections;
    await saveSections().catch(() => undefined);
  };

  // Section operations
  const handleMoveSection = (index: number, direction: 'up' | 'down') => {
    const newIdx = direction === 'up' ? index - 1 : index + 1;
    if (newIdx < 0 || newIdx >= sections.length) return;

    const list = [...sections];
    const [moved] = list.splice(index, 1);
    list.splice(newIdx, 0, moved);
    const updated = list.map((s, i) => ({ ...s, position: i }));
    void handleUpdateSections(updated);
  };

  const handleToggleSectionVisibility = (sectionId: string) => {
    const updated = sections.map((s) => (s.id === sectionId ? { ...s, isVisible: !s.isVisible } : s));
    void handleUpdateSections(updated);
  };

  const jumpPreviewToSection = useCallback((stableType: string) => {
    const foundSection = sections.find((section) => section.stableType === stableType);
    setActiveTab(foundSection?.id || stableType);

    const scrollNow = () => {
      const stage = document.getElementById('editor-preview-stage');
      if (!stage) return;
      const target = stage.querySelector<HTMLElement>(`#section-${stableType}`);
      if (!target) return;
      const stageBounds = stage.getBoundingClientRect();
      const targetBounds = target.getBoundingClientRect();
      const top = stage.scrollTop + targetBounds.top - stageBounds.top - 132;
      stage.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
    };

    window.requestAnimationFrame(() => window.requestAnimationFrame(scrollNow));
    window.setTimeout(scrollNow, 240);
  }, [sections]);

  // Sub-entity mutations
  const handleAddTimelineEvent = async (eventData: Partial<TimelineEvent>) => {
    const saveTimelineEvent = async () => {
      const res = await fetch(`/api/archives/${archive.id}/timeline`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken || ''}`
        },
        body: JSON.stringify(eventData)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !data.event) throw new Error(data.error || 'Could not save the milestone. Your details have not been cleared.');
      setTimeline((current) => current.some((item) => item.id === data.event.id) ? current : [...current, data.event]);
    };
    try {
      setSaveStatus('saving');
      await saveTimelineEvent();
      retrySaveRef.current = null;
      setSaveError('');
      setSaveStatus('saved');
    } catch (error) {
      retrySaveRef.current = saveTimelineEvent;
      setSaveStatus('error');
      setSaveError(error instanceof Error ? error.message : 'Network error while saving the milestone.');
      throw error;
    }
  };

  const handleUpdateTimelineEvent = async (id: string, updates: Partial<TimelineEvent>) => {
    const previous = timeline;
    setTimeline((current) => current.map((event) => (event.id === id ? { ...event, ...updates } : event)));
    const operation = async () => {
      const res = await fetch(`/api/archives/${archive.id}/timeline/${id}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken || ''}`
        },
        body: JSON.stringify(updates)
      });
      if (!res.ok) throw new Error(await responseError(res, 'Could not save the milestone change.'));
      const data = await res.json();
      if (data.event) setTimeline((current) => current.map((event) => (event.id === id ? data.event : event)));
    };
    try {
      await saveWithRetry(operation);
    } catch {
      setTimeline(previous);
    }
  };

  const handleReorderTimeline = async (ordered: TimelineEvent[]) => {
    const previous = timeline;
    const normalized = ordered.map((event, position) => ({ ...event, position }));
    setTimeline(normalized);
    try {
      await saveWithRetry(async () => {
        const response = await fetch(`/api/archives/${archive.id}/timeline/reorder`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerToken || ''}`
          },
          body: JSON.stringify({ orderedIds: normalized.map((event) => event.id) })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) throw new Error(data.error || 'Could not save milestone order.');
        if (Array.isArray(data.events)) setTimeline(data.events);
      });
    } catch {
      setTimeline(previous);
      throw new Error('Could not save milestone order. Use Retry save to try again.');
    }
  };

  const handleDeleteTimelineEvent = async (id: string) => {
    await saveWithRetry(async () => {
      const response = await fetch(`/api/archives/${archive.id}/timeline/${id}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken || ''}` }
      });
      if (!response.ok) throw new Error(await responseError(response, 'Could not delete the milestone.'));
      setTimeline((current) => current.filter((event) => event.id !== id));
    }).catch(() => undefined);
  };

  const handleAddMember = async (memberData: Partial<Member>) => {
    await saveWithRetry(async () => {
      const res = await fetch(`/api/archives/${archive.id}/members`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken || ''}` },
        body: JSON.stringify(memberData)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !data.member) throw new Error(data.error || 'Could not save this member.');
      setMembers((current) => current.some((member) => member.id === data.member.id) ? current : [...current, data.member]);
    });
  };

  const handleUpdateMember = async (id: string, updates: Partial<Member>) => {
    const previous = members;
    setMembers((current) => current.map((member) => (member.id === id ? { ...member, ...updates } : member)));
    try {
      await saveWithRetry(async () => {
        const res = await fetch(`/api/archives/${archive.id}/members/${id}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerToken || ''}`
          },
          body: JSON.stringify(updates)
        });
        if (!res.ok) throw new Error(await responseError(res, 'Could not save this member.'));
        const data = await res.json();
        if (data.member) setMembers((current) => current.map((member) => (member.id === id ? data.member : member)));
      });
    } catch {
      setMembers(previous);
    }
  };

  const handleDeleteMember = async (id: string) => {
    await saveWithRetry(async () => {
      const response = await fetch(`/api/archives/${archive.id}/members/${id}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken || ''}` }
      });
      if (!response.ok) throw new Error(await responseError(response, 'Could not delete this member.'));
      setMembers((current) => current.filter((member) => member.id !== id));
    }).catch(() => undefined);
  };

  const handleReorderMembers = async (ordered: Member[]) => {
    const previous = members;
    const normalized = ordered.map((member, position) => ({ ...member, position }));
    setMembers(normalized);
    try {
      await saveWithRetry(async () => {
        const response = await fetch(`/api/archives/${archive.id}/members/reorder`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken || ''}` },
          body: JSON.stringify({ orderedIds: normalized.map((member) => member.id) })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) throw new Error(data.error || 'Could not save member order.');
        if (Array.isArray(data.members)) setMembers(data.members);
      });
    } catch {
      setMembers(previous);
      throw new Error('Could not save member order. Use Retry save to try again.');
    }
  };

  const handleAddMedia = async (mediaData: Partial<MediaItem>) => {
    const registerMedia = async () => {
      const res = await fetch(`/api/archives/${archive.id}/media`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${ownerToken || ''}`
        },
        body: JSON.stringify(mediaData)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !data.item) throw new Error(data.error || 'Upload failed. Your selected media has not been removed.');
      setMedia((current) => current.some((item) => item.id === data.item.id) ? current : [data.item, ...current]);
    };
    try {
      setSaveStatus('saving');
      await registerMedia();
      retrySaveRef.current = null;
      setSaveError('');
      setSaveStatus('saved');
    } catch (error) {
      retrySaveRef.current = registerMedia;
      setSaveStatus('error');
      setSaveError(error instanceof Error ? error.message : 'Network error while registering the upload.');
      throw error;
    }
  };

  const handleUpdateMedia = async (id: string, updates: Partial<MediaItem>) => {
    const previous = media;
    setMedia((current) => current.map((item) => (item.id === id ? { ...item, ...updates } : item)));
    try {
      await saveWithRetry(async () => {
        const res = await fetch(`/api/archives/${archive.id}/media/${id}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerToken || ''}`
          },
          body: JSON.stringify(updates)
        });
        if (!res.ok) throw new Error(await responseError(res, 'Could not save this media item.'));
        const data = await res.json();
        if (data.item) setMedia((current) => current.map((item) => (item.id === id ? data.item : item)));
      });
    } catch {
      setMedia(previous);
    }
  };

  const handleDeleteMedia = async (id: string) => {
    await saveWithRetry(async () => {
      const response = await fetch(`/api/archives/${archive.id}/media/${id}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken || ''}` }
      });
      if (!response.ok) throw new Error(await responseError(response, 'Could not delete this media item.'));
      // The archive change is saved at this point. If the server could not
      // clean up the stored file it says so in `warning` - surface that
      // honestly as a non-blocking notice, never as a save failure.
      const data = await response.json().catch(() => ({}));
      if (data?.warning) {
        setSaveNotice(String(data.warning));
        window.setTimeout(() => setSaveNotice(''), 12000);
      }
      setMedia((current) => current.filter((item) => item.id !== id));
    }).catch(() => undefined);
  };

  const handleReorderMedia = async (ordered: MediaItem[]) => {
    const previous = media;
    const normalized = ordered.map((item, position) => ({ ...item, position }));
    setMedia(normalized);
    try {
      await saveWithRetry(async () => {
        const response = await fetch(`/api/archives/${archive.id}/media/reorder`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken || ''}` },
          body: JSON.stringify({ orderedIds: normalized.map((item) => item.id) })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) throw new Error(data.error || 'Could not save media order.');
        if (Array.isArray(data.items)) setMedia(data.items);
      });
    } catch {
      setMedia(previous);
      throw new Error('Could not save media order. Use Retry save to try again.');
    }
  };

  const handleReorderWall = async (ordered: WallPost[]) => {
    const previous = wall;
    const normalized = ordered.map((post, position) => ({ ...post, position }));
    setWall(normalized);
    try {
      await saveWithRetry(async () => {
        const response = await fetch(`/api/archives/${archive.id}/wall/reorder`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken || ''}` },
          body: JSON.stringify({ orderedIds: normalized.map((post) => post.id) })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) throw new Error(data.error || 'Could not save Memory Wall order.');
        if (Array.isArray(data.posts)) setWall(data.posts);
      });
    } catch {
      setWall(previous);
      throw new Error('Could not save Memory Wall order. Use Retry save to try again.');
    }
  };

  const handleAddWallPost = async (wallData: Partial<WallPost>) => {
    await saveWithRetry(async () => {
      const res = await fetch(`/api/archives/${archive.id}/wall`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken || ''}` },
        body: JSON.stringify(wallData)
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success || !data.post) throw new Error(data.error || 'Could not post this memory.');
      setWall((current) => current.some((post) => post.id === data.post.id) ? current : [data.post, ...current]);
    });
  };

  const handleDeleteWallPost = async (id: string) => {
    await saveWithRetry(async () => {
      const response = await fetch(`/api/archives/${archive.id}/wall/${id}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${ownerToken || ''}` }
      });
      if (!response.ok) throw new Error(await responseError(response, 'Could not delete this wall post.'));
      setWall((current) => current.filter((post) => post.id !== id));
    }).catch(() => undefined);
  };

  const handleToggleHideWallPost = async (id: string, isHidden: boolean) => {
    await saveWithRetry(async () => {
      const response = await fetch(`/api/archives/${archive.id}/wall/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${ownerToken || ''}` },
        body: JSON.stringify({ isHidden })
      });
      if (!response.ok) throw new Error(await responseError(response, 'Could not update this wall post.'));
      setWall((current) => current.map((post) => (post.id === id ? { ...post, isHidden } : post)));
    }).catch(() => undefined);
  };

  const updateAccessPin = async (field: 'editorPin' | 'viewerPin', pin: string) => {
    await saveWithRetry(async () => {
      // Fetch + token handoff inside the exclusive queue (see saveArchive).
      await enqueueBaseSave(async () => {
        const response = await fetch(`/api/archives/${archive.id}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${ownerToken || ''}`
          },
          body: JSON.stringify({ [field]: pin, baseVersion: baseUpdatedAtRef.current })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(data.error || 'Could not update PIN.');
        if (data?.archive?.saveVersion) baseUpdatedAtRef.current = data.archive.saveVersion;
      });
    });
  };

  return (
    <div className="archive-editor h-[100dvh] w-full flex flex-col bg-neutral-950 text-neutral-100 overflow-hidden">
      
      {/* Top Studio Bar */}
      <header className="h-16 bg-neutral-900/90 border-b border-white/10 px-3 sm:px-6 flex items-center justify-between z-30 flex-shrink-0">
        
        {/* Left: Exit & Archive Info */}
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            onClick={onExitToPlatform}
            className="min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 justify-center p-2 rounded-xl text-neutral-400 hover:text-white bg-white/5 hover:bg-white/10 transition-colors flex items-center gap-1.5 text-xs font-medium cursor-pointer flex-shrink-0"
            title="Return to Main Platform"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline">Platform</span>
          </button>

          <div className="h-5 w-px bg-white/10 hidden sm:block flex-shrink-0" />

          <div className="min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <span className="text-xs sm:text-sm font-bold font-serif text-white truncate max-w-[120px] sm:max-w-xs">
                {archive.title}
              </span>
              <span className="text-[9px] sm:text-[10px] font-mono uppercase px-1.5 py-0.5 rounded bg-amber-400/15 text-amber-300 border border-amber-400/30 flex-shrink-0">
                {archive.deploymentStatus === 'deployed' ? 'Live' : 'Draft'}
              </span>
            </div>
            <div className="text-[10px] sm:text-[11px] text-neutral-400 flex items-center gap-1.5 truncate">
              <span className="font-mono truncate">{archive.workspaceSlug}</span>
              <span>·</span>
              <span className="text-[10px] flex-shrink-0">
                {saveStatus === 'saving' && '⏳ Saving...'}
                {saveStatus === 'saved' && '✓ Saved'}
                {saveStatus === 'error' && (
                  <button
                    type="button"
                    onClick={() => void runRetry()}
                    className="min-h-8 px-2.5 rounded-md text-amber-200 bg-amber-400/15 hover:bg-amber-400/25 border border-amber-400/30 font-semibold"
                    title="Retry the last failed save"
                  >
                    Save failed · Retry or refresh{retryCount ? ` (${retryCount})` : ''}
                  </button>
                )}
              </span>
            </div>
          </div>
        </div>

        {/* Center: Viewport Mode Switcher (Desktop Only) */}
        <div className="hidden lg:flex items-center gap-1 bg-black/40 p-1 rounded-xl border border-white/10">
          <button
            onClick={() => setViewport('desktop')}
            className={`min-h-10 min-w-10 inline-flex items-center justify-center rounded-lg text-xs transition-all cursor-pointer ${
              viewport === 'desktop' ? 'bg-amber-400 text-neutral-950 font-semibold' : 'text-neutral-400 hover:text-white'
            }`}
            title="Desktop View (100%)"
          >
            <Monitor className="w-4 h-4" />
          </button>
          <button
            onClick={() => setViewport('tablet')}
            className={`min-h-10 min-w-10 inline-flex items-center justify-center rounded-lg text-xs transition-all cursor-pointer ${
              viewport === 'tablet' ? 'bg-amber-400 text-neutral-950 font-semibold' : 'text-neutral-400 hover:text-white'
            }`}
            title="Tablet View (768px)"
          >
            <Tablet className="w-4 h-4" />
          </button>
          <button
            onClick={() => setViewport('mobile')}
            className={`min-h-10 min-w-10 inline-flex items-center justify-center rounded-lg text-xs transition-all cursor-pointer ${
              viewport === 'mobile' ? 'bg-amber-400 text-neutral-950 font-semibold' : 'text-neutral-400 hover:text-white'
            }`}
            title="Mobile View (375px)"
          >
            <Smartphone className="w-4 h-4" />
          </button>
        </div>

        {/* Right: History & Choose Domain / Deploy button */}
        <div className="flex items-center gap-1.5 sm:gap-2.5 flex-shrink-0">
          <button
            onClick={() => setIsAccessHistoryModalOpen(true)}
            className="hidden lg:flex p-2 rounded-xl text-emerald-300 hover:text-white bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-xs font-medium items-center gap-1.5 cursor-pointer shadow-sm transition-all"
            title="View Security & Access History (Last 5 PIN/Edit Events)"
          >
            <ShieldCheck className="w-4 h-4 text-emerald-400" />
            <span className="hidden md:inline">Access Log</span>
          </button>

          <button
            onClick={() => setIsRevisionsModalOpen(true)}
            className="hidden lg:flex p-2 rounded-xl text-neutral-300 hover:text-white bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-medium items-center gap-1.5 cursor-pointer"
            title="View Revision Snapshots"
          >
            <History className="w-4 h-4 text-amber-400" />
            <span className="hidden md:inline">Revisions</span>
          </button>

          {/* Primary Deployment Action */}
          <button
            onClick={() => setIsDeployModalOpen(true)}
            id="open-deploy-modal-btn"
            className="min-h-11 sm:min-h-0 inline-flex items-center px-3 sm:px-5 py-2 rounded-xl text-xs sm:text-sm font-semibold text-neutral-950 bg-gradient-to-r from-amber-400 via-amber-300 to-yellow-300 hover:brightness-110 shadow-lg shadow-amber-500/20 active:scale-95 transition-all flex items-center gap-1.5 sm:gap-2 cursor-pointer"
          >
            <Rocket className="w-3.5 sm:w-4 h-3.5 sm:h-4" />
            <span className="hidden sm:inline">{archive.deploymentStatus === 'deployed' ? 'Domain & Update' : 'Choose Domain & Deploy'}</span>
            <span className="sm:hidden">Deploy</span>
          </button>
        </div>

      </header>

      {saveNotice && saveStatus !== 'error' && (
        <div role="status" aria-live="polite" className="z-40 flex items-center justify-between gap-2 border-b border-amber-300/30 bg-amber-950/90 px-4 py-2 text-sm text-amber-100">
          <div>{saveNotice}</div>
          <button type="button" onClick={() => setSaveNotice('')} className="shrink-0 rounded-lg border border-white/20 px-3 py-1 font-semibold hover:bg-white/10">OK</button>
        </div>
      )}

      {saveStatus === 'error' && (
        <div role="alert" aria-live="assertive" className="z-40 flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-rose-400/30 bg-rose-950/95 px-4 py-2.5 text-sm text-rose-100">
          <div>
            <span className="font-semibold">Not saved yet.</span>{' '}
            {saveError || 'The server did not confirm durable storage.'} Retry once. If it still fails, refresh the page. A copy of the unconfirmed editor state is stored on this device. If the archive was saved elsewhere in the meantime, that newer saved version stays unchanged and the on-device copy is kept separately instead of replacing it.
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button type="button" onClick={() => void runRetry()} className="min-h-11 rounded-xl bg-amber-400 px-4 font-bold text-neutral-950 hover:brightness-110 disabled:opacity-50">
              Retry save now
            </button>
            <button type="button" onClick={() => {
              if (window.confirm('Refresh OnceHere now? The editor recovery copy will be offered after the page reloads.')) window.location.reload();
            }} className="min-h-11 rounded-xl border border-white/20 px-4 font-semibold text-white hover:bg-white/10" title="Refresh the page and restore the on-device recovery copy">
              Refresh page
            </button>
          </div>
        </div>
      )}

      {/* Mobile / Tablet Studio Navigation Switcher Tab Bar */}
      <nav aria-label="Mobile editor" className="lg:hidden fixed inset-x-0 bottom-0 flex items-center justify-around bg-neutral-900/95 border-t border-white/10 px-2 pt-2 pb-[calc(0.5rem+env(safe-area-inset-bottom))] z-50 backdrop-blur-xl shadow-[0_-12px_30px_rgba(0,0,0,.45)]">
        <button
          onClick={() => setMobileStudioTab('preview')}
          className={`min-h-12 flex-1 max-w-28 flex flex-col items-center justify-center gap-0.5 px-2 py-1 rounded-xl text-[11px] font-semibold transition-all cursor-pointer ${
            mobileStudioTab === 'preview' ? 'bg-amber-400 text-neutral-950 shadow-md' : 'text-neutral-400 hover:text-white bg-white/5'
          }`}
        >
          <Eye className="w-3.5 h-3.5" />
          <span>Preview</span>
        </button>

        <button
          onClick={() => setMobileStudioTab('inspector')}
          className={`min-h-12 flex-1 max-w-28 flex flex-col items-center justify-center gap-0.5 px-2 py-1 rounded-xl text-[11px] font-semibold transition-all cursor-pointer ${
            mobileStudioTab === 'inspector' ? 'bg-amber-400 text-neutral-950 shadow-md' : 'text-neutral-400 hover:text-white bg-white/5'
          }`}
        >
          <SlidersHorizontal className="w-3.5 h-3.5" />
          <span>Edit</span>
        </button>

        <button
          onClick={() => setMobileStudioTab('sections')}
          className={`min-h-12 flex-1 max-w-28 flex flex-col items-center justify-center gap-0.5 px-2 py-1 rounded-xl text-[11px] font-semibold transition-all cursor-pointer ${
            mobileStudioTab === 'sections' ? 'bg-amber-400 text-neutral-950 shadow-md' : 'text-neutral-400 hover:text-white bg-white/5'
          }`}
        >
          <Layout className="w-3.5 h-3.5" />
          <span>Sections</span>
        </button>
      </nav>

      {/* Main Studio Workspace */}
      <div className="flex-1 flex overflow-hidden pb-[calc(4rem+env(safe-area-inset-bottom))] lg:pb-0">
        
        {/* LEFT SIDEBAR: Sections List & Global Settings */}
        <aside className={`w-full lg:w-64 bg-neutral-900/90 lg:bg-neutral-900/60 border-r border-white/10 flex-col justify-between flex-shrink-0 ${
          mobileStudioTab === 'sections' ? 'flex' : 'hidden lg:flex'
        }`}>
          <div className="p-4 space-y-4 overflow-y-auto">
            
            {/* Global Settings Links */}
            <div className="space-y-1">
              <div className="text-[11px] font-mono uppercase tracking-wider text-neutral-400 px-2 py-1">
                Global Customization
              </div>
              <button
                onClick={() => {
                  setActiveTab('theme');
                  setMobileStudioTab('inspector');
                }}
                className={`w-full px-3 py-2 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-colors cursor-pointer ${
                  activeTab === 'theme' ? 'bg-amber-400/15 text-amber-300 border border-amber-400/30' : 'text-neutral-300 hover:bg-white/5'
                }`}
              >
                <span className="flex items-center gap-2">
                  <Palette className="w-4 h-4 text-amber-400" />
                  <span>Visual Themes</span>
                </span>
                <span className="text-[10px] font-mono capitalize">{archive.themeId.split('-')[0]}</span>
              </button>

              <button
                onClick={() => {
                  setActiveTab('access');
                  setMobileStudioTab('inspector');
                }}
                className={`w-full px-3 py-2 rounded-xl text-xs font-medium text-left flex items-center justify-between transition-colors cursor-pointer ${
                  activeTab === 'access' ? 'bg-amber-400/15 text-amber-300 border border-amber-400/30' : 'text-neutral-300 hover:bg-white/5'
                }`}
              >
                <span className="flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-amber-400" />
                  <span>Access & Privacy</span>
                </span>
                <span className="text-[10px] font-mono capitalize">{archive.visibility}</span>
              </button>
            </div>

            {/* Sections Management */}
            <div className="space-y-1 pt-3 border-t border-white/10">
              <div className="text-[11px] font-mono uppercase tracking-wider text-neutral-400 px-2 py-1 flex items-center justify-between">
                <span>Archive Sections</span>
                <span className="text-[10px]">{sections.length} sections</span>
              </div>

              <div className="space-y-1">
                {sections.map((sec, index) => {
                  const isActive = activeTab === sec.id;
                  return (
                    <div
                      key={sec.id}
                      className={`group rounded-xl p-2 transition-all flex items-center justify-between text-xs cursor-pointer ${
                        isActive
                          ? 'bg-amber-400/15 border border-amber-400/30 text-amber-200'
                          : 'bg-white/[0.02] hover:bg-white/5 border border-white/5 text-neutral-300'
                      }`}
                    >
                      <button
                        onClick={() => {
                          jumpPreviewToSection(sec.stableType);
                          setMobileStudioTab('inspector');
                        }}
                        className="flex-1 text-left truncate flex items-center gap-2 font-medium"
                      >
                        <Layout className="w-3.5 h-3.5 text-neutral-400" />
                        <span className="truncate">{sec.displayTitle || sec.navigationLabel}</span>
                      </button>

                      {/* Reorder and visibility icons */}
                      <div className="flex items-center gap-0.5 opacity-60 group-hover:opacity-100 transition-opacity">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleToggleSectionVisibility(sec.id);
                          }}
                          className="p-1 text-neutral-400 hover:text-white"
                          title={sec.isVisible ? 'Hide section' : 'Show section'}
                        >
                          {sec.isVisible ? <Eye className="w-3 h-3 text-emerald-400" /> : <EyeOff className="w-3 h-3 text-neutral-600" />}
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleMoveSection(index, 'up');
                          }}
                          disabled={index === 0}
                          className="p-1 text-neutral-400 hover:text-white disabled:opacity-20"
                        >
                          <ChevronUp className="w-3 h-3" />
                        </button>
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            handleMoveSection(index, 'down');
                          }}
                          disabled={index === sections.length - 1}
                          className="p-1 text-neutral-400 hover:text-white disabled:opacity-20"
                        >
                          <ChevronDown className="w-3 h-3" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

          </div>

          {/* Footer of left sidebar */}
          <div className="p-4 pb-6 border-t border-white/10 bg-neutral-950/60 text-[11px] text-neutral-400 space-y-3">
            <div className="grid grid-cols-2 gap-2 lg:hidden">
              <button type="button" onClick={() => setIsAccessHistoryModalOpen(true)} className="min-h-11 rounded-xl bg-emerald-500/10 border border-emerald-500/25 text-emerald-200 flex flex-col items-center justify-center gap-1"><ShieldCheck className="w-4 h-4" /><span>Access</span></button>
              <button type="button" onClick={() => setIsRevisionsModalOpen(true)} className="min-h-11 rounded-xl bg-white/5 border border-white/10 text-neutral-200 flex flex-col items-center justify-center gap-1"><History className="w-4 h-4" /><span>History</span></button>
            </div>
            <div>Owner Studio Active</div>
            <div className="text-amber-400/80 font-mono mt-0.5 truncate">/workspace/{archive.workspaceSlug}</div>
            <details className="pt-1">
              <summary className="cursor-pointer list-none text-[11px] underline underline-offset-4 decoration-dotted text-neutral-400 hover:text-neutral-200">
                Limits
              </summary>
              <ArchiveLimitsPanel className="mt-2" />
            </details>
          </div>
        </aside>

        {/* CENTER: Live Interactive Preview Stage */}
        <main
          id="editor-preview-stage"
          data-archive-preview-scroll
          className={`flex-1 bg-neutral-950 flex-col items-center justify-start overflow-y-auto p-2 sm:p-4 lg:p-6 custom-scrollbar scroll-smooth overscroll-contain ${
            mobileStudioTab === 'preview' ? 'flex' : 'hidden lg:flex'
          }`}
        >
          {/* Quick Preview Section Jumper Bar */}
          <div className="w-full max-w-4xl mb-3.5 flex items-center justify-between gap-2 px-3.5 py-2 rounded-2xl bg-neutral-900/95 border border-white/10 text-xs shadow-xl backdrop-blur-md sticky top-0 z-30">
            <span className="text-[11px] font-mono uppercase text-amber-400 font-semibold flex items-center gap-1.5 shrink-0">
              <Eye className="w-3.5 h-3.5 text-amber-400" />
              <span className="hidden sm:inline">Jump Section:</span>
            </span>
            <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
              {[
                { id: 'hero', label: 'Hero Cover' },
                { id: 'timeline', label: 'Journey' },
                { id: 'members', label: 'Yearbook' },
                { id: 'media-vault', label: 'Media Vault' },
                { id: 'memory-wall', label: 'Memory Wall' },
                { id: 'closing', label: 'Farewell' }
              ].map((item) => {
                const isItemActive = activeTab === item.id || sections.find((s) => s.id === activeTab)?.stableType === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => jumpPreviewToSection(item.id)}
                    className={`px-3 min-h-11 sm:min-h-9 inline-flex items-center rounded-xl text-[11px] font-medium transition-all cursor-pointer whitespace-nowrap ${
                      isItemActive
                        ? 'bg-amber-400 text-neutral-950 font-bold shadow-md'
                        : 'bg-white/5 text-neutral-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            {/* Scroll to Top button */}
            <button
              onClick={() => {
                const stage = document.getElementById('editor-preview-stage');
                if (stage) stage.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              title="Scroll to Top"
              className="min-h-10 min-w-10 inline-flex items-center justify-center rounded-lg bg-white/5 hover:bg-white/10 text-neutral-300 hover:text-amber-400 text-xs transition-colors shrink-0 cursor-pointer"
            >
              <ChevronUp className="w-4 h-4" />
            </button>
          </div>

          {/* Device Mockup Shell */}
          <div
            className={`w-full transition-all duration-300 rounded-3xl overflow-hidden shadow-2xl border bg-neutral-950 flex flex-col ${
              viewport === 'mobile'
                ? 'max-w-[400px] border-neutral-700 ring-8 ring-neutral-900 shadow-[0_25px_60px_-15px_rgba(0,0,0,0.9)] my-2'
                : viewport === 'tablet'
                ? 'max-w-[800px] border-neutral-700 ring-6 ring-neutral-900 shadow-[0_25px_60px_-15px_rgba(0,0,0,0.8)] my-2'
                : 'max-w-full border-white/15'
            }`}
          >
            {/* Simulated Device Top Notch for Mobile/Tablet */}
            {viewport === 'mobile' && (
              <div className="bg-neutral-900 py-2.5 px-6 flex items-center justify-between text-[11px] text-neutral-400 font-mono border-b border-neutral-800 shrink-0">
                <span>9:41</span>
                <div className="w-24 h-4 rounded-full bg-neutral-950 border border-neutral-800 mx-auto" />
                <div className="flex items-center gap-1.5 text-neutral-400">
                  <span>5G</span>
                  <span>100%</span>
                </div>
              </div>
            )}
            {viewport === 'tablet' && (
              <div className="bg-neutral-900 py-1.5 px-6 flex items-center justify-between text-[10px] text-neutral-400 font-mono border-b border-neutral-800 shrink-0">
                <span>Tablet Preview (768px)</span>
                <div className="w-16 h-2 rounded-full bg-neutral-950 border border-neutral-800" />
                <span>100%</span>
              </div>
            )}

            {/* Live Interactive Public View Component inside Preview Frame */}
            <div className="w-full flex-1 overflow-x-hidden">
              <ArchivePublicView
                archive={archive}
                sections={sections}
                timeline={timeline}
                members={members}
                media={media}
                wall={wall}
                albums={albums}
                ownerToken={ownerToken}
                isPreviewMode={true}
                focusedSectionId={activeTab}
                onUpdateArchive={(up) => setArchive((prev) => ({ ...prev, ...up }))}
                onAddWallPost={(post) => setWall((prev) => [post, ...prev])}
                onDeleteWallPost={handleDeleteWallPost}
                onToggleHideWallPost={handleToggleHideWallPost}
              />
            </div>
          </div>
        </main>

        {/* RIGHT PANEL: Active Inspector & Section Settings */}
        <aside className={`w-full lg:w-96 bg-neutral-900/95 lg:bg-neutral-900/80 border-l border-white/10 flex-col flex-shrink-0 ${
          mobileStudioTab === 'inspector' ? 'flex' : 'hidden lg:flex'
        }`}>
          <SectionSettingsPanel
            activeTab={activeTab}
            archive={archive}
            sections={sections}
            timeline={timeline}
            members={members}
            media={media}
            wall={wall}
            ownerToken={ownerToken}
            onOpenAccessHistory={() => setIsAccessHistoryModalOpen(true)}
            onChangeEditorPin={(pin) => updateAccessPin('editorPin', pin)}
            onChangeViewerPin={(pin) => updateAccessPin('viewerPin', pin)}
            onUpdateArchive={(up) => setArchive({ ...archive, ...up })}
            onUpdateSections={(updated) => void handleUpdateSections(updated)}
            onAddTimelineEvent={handleAddTimelineEvent}
            onUpdateTimelineEvent={handleUpdateTimelineEvent}
            onReorderTimeline={handleReorderTimeline}
            onDeleteTimelineEvent={handleDeleteTimelineEvent}
            onAddMember={handleAddMember}
            onUpdateMember={handleUpdateMember}
            onDeleteMember={handleDeleteMember}
            onReorderMembers={handleReorderMembers}
            onAddMedia={handleAddMedia}
            onUpdateMedia={handleUpdateMedia}
            onDeleteMedia={handleDeleteMedia}
            onReorderMedia={handleReorderMedia}
            onAddWallPost={handleAddWallPost}
            onDeleteWallPost={handleDeleteWallPost}
            onToggleHideWallPost={handleToggleHideWallPost}
            onReorderWall={handleReorderWall}
          />
        </aside>

      </div>

      {/* Access History Modal (Transparency Log: Last 5 Entries) */}
      <AccessHistoryModal
        isOpen={isAccessHistoryModalOpen}
        onClose={() => setIsAccessHistoryModalOpen(false)}
        archiveId={archive.id}
        archiveTitle={archive.title}
        ownerToken={ownerToken}
      />

      {/* Deploy & Domain Selection Modal */}
      <DeployModal
        isOpen={isDeployModalOpen}
        onClose={() => setIsDeployModalOpen(false)}
        archive={archive}
        sections={sections}
        timeline={timeline}
        members={members}
        media={media}
        wall={wall}
        albums={albums}
        ownerToken={ownerToken}
        onDeploySuccess={(updated) => setArchive(updated)}
      />

      {/* Revision History Modal */}
      <RevisionsModal
        isOpen={isRevisionsModalOpen}
        onClose={() => setIsRevisionsModalOpen(false)}
        archiveId={archive.id}
        ownerToken={ownerToken}
        onRevisionRestored={() => {
          // Re-fetch archive data after snapshot restoration
          fetch(`/api/archives/${archive.id}`)
            .then((r) => r.json())
            .then((d) => {
              if (d.archive) setArchive(d.archive);
              if (d.sections) setSections(d.sections);
              if (d.timeline) setTimeline(d.timeline);
              if (d.members) setMembers(d.members);
              if (d.media) setMedia(d.media);
              if (d.wall) setWall(d.wall);
            });
        }}
      />

    </div>
  );
};

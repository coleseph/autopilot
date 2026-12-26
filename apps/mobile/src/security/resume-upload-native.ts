/**
 * The real picker, file system and upload behind `ResumeUploadDeps` (T-922 part 3). Kept apart from
 * resume-upload.ts so the flow and its tests load no native module.
 */
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { File } from 'expo-file-system';
import { getRandomBytes } from 'expo-crypto';
import { Platform } from 'react-native';
import { RESUME_TYPES } from '@autopilot/app-client/experience';
import { transientFileNative } from '../../modules/device-key/transient';
import type { ResumeUploadDeps } from './resume-upload';
import { expoTransientStore } from './transient-file';

const ACCEPTED_TYPES = Object.values(RESUME_TYPES);

/** The real picker, file system and upload. */
export function realResumeUploadDeps(): ResumeUploadDeps {
  return {
    pick: async () => {
      const res = await DocumentPicker.getDocumentAsync({
        type: ACCEPTED_TYPES,
        copyToCacheDirectory: false,
        multiple: false,
      });
      const a = res.canceled ? undefined : res.assets[0];
      return a === undefined
        ? null
        : { uri: a.uri, name: a.name, size: a.size ?? null, mimeType: a.mimeType ?? null };
    },
    copy: (from, to) => new File(from).copy(new File(to)),
    sizeOf: (uri) => new File(uri).size,
    createTask: (target, fileUri, onProgress) => {
      return FileSystem.createUploadTask(
        target.uploadUrl,
        fileUri,
        {
          httpMethod: 'PUT',
          uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
          headers: { ...target.uploadHeaders },
          sessionType: FileSystem.FileSystemSessionType.BACKGROUND,
        },
        (p) => {
          onProgress(p.totalBytesSent, p.totalBytesExpectedToSend);
        },
      );
    },
    transient: {
      store: expoTransientStore(),
      randomBytes: (n) => getRandomBytes(n),
      now: () => Date.now(),
      native: transientFileNative,
      platform: Platform.OS === 'ios' ? 'ios' : 'android',
    },
  };
}

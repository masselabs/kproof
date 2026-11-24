import {Platform} from 'react-native';
import RNFS from 'react-native-fs';
import type {CircuitStorage} from './circuitFiles';
import {createCircuitStorage} from './circuitStorage';

export const circuitStorage: CircuitStorage = createCircuitStorage(Platform.OS, RNFS);

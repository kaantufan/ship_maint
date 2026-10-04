import React from 'react';
import { View } from 'react-native';
// Browser content viewport has no native system bars. Device inset QA is separate.
export const SafeAreaView = ({ edges: _edges, ...props }) => <View {...props} />;
export const SafeAreaProvider = ({ children }) => <>{children}</>;
export const useSafeAreaInsets = () => ({ top: 0, left: 0, right: 0, bottom: 0 });

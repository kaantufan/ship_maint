import React from 'react';
import { Text } from 'react-native';
import glyphs from '@expo/vector-icons/build/vendor/react-native-vector-icons/glyphmaps/Ionicons.json';
import font from '@expo/vector-icons/build/vendor/react-native-vector-icons/Fonts/Ionicons.ttf?url';
const style = document.createElement('style');
style.textContent = `@font-face{font-family:PreviewIonicons;src:url('${font}') format('truetype');font-display:block}`;
document.head.append(style);
export default function Ionicons({ name, size = 24, color, style, ...props }) {
  return <Text {...props} style={[{ fontFamily: 'PreviewIonicons', fontSize: size, color }, style]}>{String.fromCodePoint(glyphs[name])}</Text>;
}

export { Ionicons };

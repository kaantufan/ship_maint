import com.android.aapt.Resources;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;

/** Converts one AAPT2 protobuf XML entry from an Android App Bundle to strict XML. */
public final class NerythAabXmlDecoder {
  private NerythAabXmlDecoder() {}

  private static String escape(String value) {
    return value.replace("&", "&amp;")
        .replace("\"", "&quot;")
        .replace("<", "&lt;")
        .replace(">", "&gt;");
  }

  private static String compiledValue(Resources.Item item) {
    switch (item.getValueCase()) {
      case REF:
        String name = item.getRef().getName();
        return name.isEmpty() ? String.format("@0x%08x", item.getRef().getId()) : "@" + name;
      case STR:
        return item.getStr().getValue();
      case RAW_STR:
        return item.getRawStr().getValue();
      case PRIM:
        Resources.Primitive primitive = item.getPrim();
        if (primitive.hasBooleanValue()) return Boolean.toString(primitive.getBooleanValue());
        if (primitive.hasIntDecimalValue()) return Integer.toString(primitive.getIntDecimalValue());
        if (primitive.hasIntHexadecimalValue()) return String.format("0x%x", primitive.getIntHexadecimalValue());
        throw new IllegalArgumentException("Unsupported compiled primitive in AAB XML");
      default:
        throw new IllegalArgumentException("Unsupported compiled value in AAB XML");
    }
  }

  private static String attributeValue(Resources.XmlAttribute attribute) {
    if (!attribute.getValue().isEmpty()) return attribute.getValue();
    if (attribute.hasCompiledItem()) return compiledValue(attribute.getCompiledItem());
    throw new IllegalArgumentException("AAB XML attribute has no value");
  }

  private static void appendNode(StringBuilder output, Resources.XmlNode node) {
    if (node.hasText()) {
      if (!node.getText().trim().isEmpty()) throw new IllegalArgumentException("AAB XML contains text content");
      return;
    }
    if (!node.hasElement()) throw new IllegalArgumentException("AAB XML contains an unsupported node");
    Resources.XmlElement element = node.getElement();
    output.append('<').append(element.getName());
    for (Resources.XmlNamespace namespace : element.getNamespaceDeclarationList()) {
      output.append(" xmlns:").append(namespace.getPrefix()).append("=\"")
          .append(escape(namespace.getUri())).append('\"');
    }
    for (Resources.XmlAttribute attribute : element.getAttributeList()) {
      String prefix = "http://schemas.android.com/apk/res/android".equals(attribute.getNamespaceUri())
          ? "android:" : "";
      output.append(' ').append(prefix).append(attribute.getName()).append("=\"")
          .append(escape(attributeValue(attribute))).append('\"');
    }
    if (element.getChildCount() == 0) {
      output.append("/>");
      return;
    }
    output.append('>');
    for (Resources.XmlNode child : element.getChildList()) appendNode(output, child);
    output.append("</").append(element.getName()).append('>');
  }

  public static void main(String[] arguments) throws IOException {
    if (arguments.length != 1) throw new IllegalArgumentException("Expected one AAB XML input path");
    Path input = Path.of(arguments[0]);
    if (!Files.isRegularFile(input) || Files.isSymbolicLink(input) || Files.size(input) > 4 * 1024 * 1024) {
      throw new IllegalArgumentException("AAB XML input is unsafe");
    }
    Resources.XmlNode node = Resources.XmlNode.parseFrom(Files.readAllBytes(input));
    StringBuilder output = new StringBuilder("<?xml version=\"1.0\" encoding=\"utf-8\"?>");
    appendNode(output, node);
    System.out.println(output);
  }
}

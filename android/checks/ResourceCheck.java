import org.w3c.dom.Element;
import org.w3c.dom.NamedNodeMap;
import org.w3c.dom.Node;
import org.w3c.dom.NodeList;

import java.io.File;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import javax.xml.parsers.DocumentBuilderFactory;

/**
 * A stand-in for part of aapt2: checks that the XML parses, that every android: name exists and that
 * every reference leads somewhere, then writes an R.java to compile against.
 * Arguments: the main source folder, the folder for R.java. Wants the framework classes on the class path.
 */
public class ResourceCheck {
    static final String ANDROID = "http://schemas.android.com/apk/res/android";
    static final Map<String, TreeSet<String>> defined = new TreeMap<>();
    static final List<String> problems = new ArrayList<>();

    public static void main(String[] args) throws Exception {
        Path main = Paths.get(args[0]);
        DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
        factory.setNamespaceAware(true);
        Map<Path, Element> roots = new TreeMap<>();
        List<Path> files;
        try (Stream<Path> walk = Files.walk(main)) {
            files = walk.filter(p -> p.toString().endsWith(".xml")).collect(Collectors.toList());
        }
        for (Path p : files) {
            Element root = factory.newDocumentBuilder().parse(p.toFile()).getDocumentElement();
            roots.put(p, root);
            String folder = p.getParent().getFileName().toString();
            if (folder.startsWith("values")) {
                for (Node n = root.getFirstChild(); n != null; n = n.getNextSibling()) {
                    if (n instanceof Element) define(n.getNodeName(), ((Element) n).getAttribute("name"));
                }
            } else if (!folder.equals("main")) {
                define(folder.replaceAll("-.*", ""), p.getFileName().toString().replace(".xml", ""));
            }
        }
        for (Map.Entry<Path, Element> e : roots.entrySet()) check(e.getKey(), e.getValue());
        if (!problems.isEmpty()) {
            problems.forEach(System.err::println);
            System.exit(1);
        }
        StringBuilder r = new StringBuilder("package app.dotted;\npublic final class R {\n");
        int id = 0x7f010000;
        for (Map.Entry<String, TreeSet<String>> type : defined.entrySet()) {
            r.append("  public static final class ").append(type.getKey()).append(" {\n");
            for (String name : type.getValue()) r.append("    public static final int ").append(name).append(" = ").append(id++).append(";\n");
            r.append("  }\n");
        }
        Path out = new File(args[1], "app/dotted/R.java").toPath();
        Files.createDirectories(out.getParent());
        Files.write(out, r.append("}\n").toString().getBytes("UTF-8"));
        System.out.println("resources: " + files.size() + " files in order");
    }

    static void define(String type, String name) {
        defined.computeIfAbsent(type, k -> new TreeSet<>()).add(name);
    }

    static void check(Path file, Element e) {
        NamedNodeMap attributes = e.getAttributes();
        for (int i = 0; i < attributes.getLength(); i++) {
            Node a = attributes.item(i);
            if (ANDROID.equals(a.getNamespaceURI())) need(file, "attr", a.getLocalName());
            value(file, a.getNodeValue());
        }
        if (e.getNodeName().equals("item") && e.getAttribute("name").startsWith("android:")) {
            need(file, "attr", e.getAttribute("name").substring(8));
        }
        NodeList children = e.getChildNodes();
        for (int i = 0; i < children.getLength(); i++) {
            if (children.item(i) instanceof Element) check(file, (Element) children.item(i));
            else value(file, children.item(i).getNodeValue());
        }
    }

    static void value(Path file, String value) {
        if (value == null) return;
        Matcher m = Pattern.compile("^@(android:)?(\\w+)/([\\w.]+)$").matcher(value.trim());
        if (!m.matches()) return;
        if (m.group(1) != null) need(file, m.group(2), m.group(3).replace('.', '_'));
        else if (!defined.getOrDefault(m.group(2), new TreeSet<>()).contains(m.group(3))) {
            problems.add(file + ": nothing called " + value.trim());
        }
    }

    static void need(Path file, String type, String name) {
        try {
            Class.forName("android.R$" + type, false, ResourceCheck.class.getClassLoader()).getField(name);
        } catch (ReflectiveOperationException e) {
            problems.add(file + ": Android has no " + type + " called " + name);
        }
    }
}

import org.w3c.dom.Element;
import org.w3c.dom.NodeList;

import java.io.File;
import javax.xml.parsers.DocumentBuilderFactory;

/** Finds a package in Google's SDK catalogue: prints "file-name sha1". Arguments: catalogue, package path, host OS. */
public class SdkPackage {
    public static void main(String[] args) throws Exception {
        DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
        factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
        NodeList packages = factory.newDocumentBuilder().parse(new File(args[0])).getElementsByTagName("remotePackage");
        for (int i = 0; i < packages.getLength(); i++) {
            Element pack = (Element) packages.item(i);
            if (!pack.getAttribute("path").equals(args[1])) continue;
            NodeList archives = pack.getElementsByTagName("archive");
            for (int j = 0; j < archives.getLength(); j++) {
                Element archive = (Element) archives.item(j);
                String os = text(archive, "host-os");
                if (!os.isEmpty() && !os.equals(args[2])) continue;
                Element complete = (Element) archive.getElementsByTagName("complete").item(0);
                String url = text(complete, "url");
                String sum = text(complete, "checksum");
                if (url.matches("[A-Za-z0-9._-]+") && sum.matches("[0-9a-f]{40}")) {
                    System.out.println(url + " " + sum);
                    return;
                }
            }
        }
        System.err.println("No usable entry for " + args[1] + " on " + args[2]);
        System.exit(1);
    }

    private static String text(Element in, String tag) {
        NodeList found = in.getElementsByTagName(tag);
        return found.getLength() == 0 ? "" : found.item(0).getTextContent().trim();
    }
}

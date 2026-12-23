package com.github.addshore.facebook.data.image.exif;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;

/** Locate Facebook's legacy and newer extracted export layouts without rewriting album JSON. */
final class ExportPaths {

    private static final String POSTS = "posts";
    private static final String[] ACTIVITY_NAMES = {"your_activity_across_facebook", "your_facebook_activity"};

    private ExportPaths() {}

    static File findPostsDirectory(File selected) throws IOException {
        Path root = selected.toPath().toAbsolutePath().normalize();
        List<Path> candidates = new ArrayList<>();
        if (root.getFileName() != null && POSTS.equals(root.getFileName().toString())) {
            addCandidate(candidates, root);
        } else {
            addCandidate(candidates, root.resolve(POSTS));
            for (String activity : ACTIVITY_NAMES) {
                addCandidate(candidates, root.resolve(activity).resolve(POSTS));
            }
        }
        if (candidates.isEmpty()) {
            throw new IOException("Cannot find a posts/album directory under: " + root
                    + ". Select the extracted Facebook export, activity directory or posts directory.");
        }
        if (candidates.size() > 1) {
            throw new IOException("Multiple posts/album directories found under: " + root
                    + ". Select the intended posts directory directly.");
        }
        return candidates.get(0).toFile();
    }

    private static void addCandidate(List<Path> candidates, Path posts) {
        if (Files.isDirectory(posts.resolve("album"))) {
            candidates.add(posts);
        }
    }

    /**
     * Resolve only files inside the selected posts tree. Modern exports may include
     * an activity-folder prefix in the URI, whereas older exports start at posts/.
     */
    static File resolveImage(File postsDirectory, String uri) throws IOException {
        Path posts = postsDirectory.toPath().toAbsolutePath().normalize();
        String normalized = uri.replace('\\', '/');
        String[] segments = normalized.split("/", -1);

        for (String segment : segments) {
            if (segment.isEmpty() || segment.equals(".") || segment.equals("..")
                    || segment.indexOf(':') >= 0 || segment.indexOf('\0') >= 0) {
                throw new IOException("Unsafe photo path: " + uri);
            }
        }

        int first = 0;
        String parentName = posts.getParent().getFileName() == null
                ? "" : posts.getParent().getFileName().toString();
        for (String activity : ACTIVITY_NAMES) {
            if (segments[0].equals(activity)) {
                if (!activity.equals(parentName)) {
                    throw new IOException("Photo path does not match the selected activity directory: " + uri);
                }
                first = 1;
                break;
            }
        }
        if (segments.length <= first + 1 || !POSTS.equals(segments[first])) {
            throw new IOException("Photo path must start with posts/ or the selected activity directory: " + uri);
        }

        Path image = posts;
        try {
            for (int i = first + 1; i < segments.length; i++) {
                image = image.resolve(segments[i]);
            }
        } catch (InvalidPathException e) {
            throw new IOException("Invalid photo path: " + uri, e);
        }
        // Resolve symlinks before processing any image; never read/write outside posts.
        Path realPosts = posts.toRealPath();
        if (!Files.isRegularFile(image)) {
            throw new IOException("Photo file does not exist in the expected location: " + uri);
        }
        Path realImage = image.toRealPath();
        if (!realImage.startsWith(realPosts)) {
            throw new IOException("Photo path escapes the selected posts directory: " + uri);
        }
        return realImage.toFile();
    }
}

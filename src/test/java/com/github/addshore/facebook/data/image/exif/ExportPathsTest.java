package com.github.addshore.facebook.data.image.exif;

import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import java.io.File;
import java.io.IOException;
import java.nio.file.Files;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

public class ExportPathsTest {

    @Rule public TemporaryFolder temp = new TemporaryFolder();

    private File posts(String activity) throws IOException {
        File root = temp.getRoot();
        if (activity != null) {
            root = new File(root, activity);
        }
        File posts = new File(root, "posts");
        Files.createDirectories(new File(posts, "album").toPath());
        return posts;
    }

    private File image(File posts) throws IOException {
        File photo = new File(posts, "media/photo.jpg");
        Files.createDirectories(photo.getParentFile().toPath());
        Files.createFile(photo.toPath());
        return photo.getCanonicalFile();
    }

    @Test public void legacyExport() throws IOException {
        File posts = posts(null);
        assertEquals(posts, ExportPaths.findPostsDirectory(temp.getRoot()));
        assertEquals(posts, ExportPaths.findPostsDirectory(posts));
        assertEquals(image(posts), ExportPaths.resolveImage(posts, "posts/media/photo.jpg"));
    }

    @Test public void acrossFacebookExport() throws IOException {
        File posts = posts("your_activity_across_facebook");
        assertEquals(posts, ExportPaths.findPostsDirectory(temp.getRoot()));
        assertEquals(posts, ExportPaths.findPostsDirectory(posts.getParentFile()));
        assertEquals(posts, ExportPaths.findPostsDirectory(posts));
        File photo = image(posts);
        assertEquals(photo, ExportPaths.resolveImage(posts, "your_activity_across_facebook/posts/media/photo.jpg"));
        assertEquals(photo, ExportPaths.resolveImage(posts, "posts/media/photo.jpg"));
    }

    @Test public void facebookActivityExport() throws IOException {
        File posts = posts("your_facebook_activity");
        assertEquals(posts, ExportPaths.findPostsDirectory(temp.getRoot()));
        assertEquals(posts, ExportPaths.findPostsDirectory(posts.getParentFile()));
        assertEquals(posts, ExportPaths.findPostsDirectory(posts));
        File photo = image(posts);
        assertEquals(photo, ExportPaths.resolveImage(posts, "your_facebook_activity/posts/media/photo.jpg"));
        assertEquals(photo, ExportPaths.resolveImage(posts, "posts/media/photo.jpg"));
        assertEquals(photo, ExportPaths.resolveImage(posts, "your_facebook_activity\\posts\\media\\photo.jpg"));
    }

    @Test public void ambiguousRootIsRejected() throws IOException {
        posts(null);
        File modernPosts = posts("your_facebook_activity");
        assertThrows(IOException.class, () -> ExportPaths.findPostsDirectory(temp.getRoot()));
        assertEquals(modernPosts, ExportPaths.findPostsDirectory(modernPosts));
    }

    @Test public void missingAlbumDirectoryIsRejected() throws IOException {
        assertThrows(IOException.class, () -> ExportPaths.findPostsDirectory(temp.getRoot()));
    }

    @Test public void wrongActivityIsRejected() throws IOException {
        File posts = posts("your_facebook_activity");
        image(posts);
        assertThrows(IOException.class, () -> ExportPaths.resolveImage(posts, "your_activity_across_facebook/posts/media/photo.jpg"));
    }

    @Test public void missingImageIsRejected() throws IOException {
        File posts = posts(null);
        assertThrows(IOException.class, () -> ExportPaths.resolveImage(posts, "posts/media/missing.jpg"));
    }

    @Test public void absoluteAndTraversalPathsAreRejected() throws IOException {
        File posts = posts(null);
        image(posts);
        for (String uri : new String[]{"/posts/media/photo.jpg", "C:/posts/media/photo.jpg",
                "//host/share/photo.jpg", "posts/../photo.jpg", "posts/media/../photo.jpg",
                "posts/media/photo.jpg:stream", "posts//media/photo.jpg", "media/photo.jpg"}) {
            assertThrows(uri, IOException.class, () -> ExportPaths.resolveImage(posts, uri));
        }
    }

    @Test public void directoryIsNotImage() throws IOException {
        File posts = posts(null);
        assertThrows(IOException.class, () -> ExportPaths.resolveImage(posts, "posts/album"));
    }

    @Test public void symlinkEscapingPostsIsRejected() throws IOException {
        File posts = posts(null);
        File outside = temp.newFile("outside.jpg");
        PathHelper.createSymlinkOrSkip(new File(posts, "escape.jpg"), outside);
        assertThrows(IOException.class, () -> ExportPaths.resolveImage(posts, "posts/escape.jpg"));
    }

    private static class PathHelper {
        static void createSymlinkOrSkip(File link, File target) {
            try {
                Files.createSymbolicLink(link.toPath(), target.toPath());
            } catch (IOException | UnsupportedOperationException | SecurityException e) {
                org.junit.Assume.assumeNoException(e);
            }
        }
    }
}

package com.github.addshore.facebook.data.image.exif;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.Test;

import java.nio.file.Files;
import java.nio.file.Paths;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.TimeZone;
import java.util.function.Consumer;

import static org.junit.Assert.*;

public class PhotoTimestampsTest {
    private static final Consumer<String> IGNORE_DEBUG = message -> {};
    private static final String EXPECTED = "2024:01:01 00:00:00";
    private TimeZone originalTimeZone;

    @Before
    public void setUtc() {
        originalTimeZone = TimeZone.getDefault();
        TimeZone.setDefault(TimeZone.getTimeZone("UTC"));
    }

    @After
    public void restoreTimeZone() {
        TimeZone.setDefault(originalTimeZone);
    }

    @Test
    public void takenTimestampAcceptsBothJsonRepresentations() {
        for (String key : new String[]{"taken_timestamp", "modified_timestamp", "creation_timestamp"}) {
            for (String raw : new String[]{"1704067200", "\"1704067200\""}) {
                JSONObject metadata = new JSONObject("{\"" + key + "\":" + raw + "}");
                assertEquals(key + " " + raw, EXPECTED, PhotoTimestamps.taken(metadata, new JSONObject(), IGNORE_DEBUG));
            }
        }
    }

    @Test
    public void uploadCreationTimestampAcceptsBothJsonRepresentations() {
        for (String raw : new String[]{"1704067200", "\"1704067200\""}) {
            JSONObject photo = new JSONObject("{\"creation_timestamp\":" + raw + "}");
            assertEquals(EXPECTED, PhotoTimestamps.taken(new JSONObject(), photo, IGNORE_DEBUG));
        }
    }

    @Test
    public void takenTimestampTakesPrecedenceOverAllFallbacks() {
        JSONObject metadata = new JSONObject("{\"taken_timestamp\":1704067200,\"modified_timestamp\":1704153600,\"creation_timestamp\":1704240000}");
        JSONObject photo = new JSONObject("{\"creation_timestamp\":1704326400}");
        assertEquals(EXPECTED, PhotoTimestamps.taken(metadata, photo, IGNORE_DEBUG));
        metadata.remove("taken_timestamp");
        assertEquals("2024:01:02 00:00:00", PhotoTimestamps.taken(metadata, photo, IGNORE_DEBUG));
        metadata.remove("modified_timestamp");
        assertEquals("2024:01:03 00:00:00", PhotoTimestamps.taken(metadata, photo, IGNORE_DEBUG));
        metadata.remove("creation_timestamp");
        assertEquals("2024:01:04 00:00:00", PhotoTimestamps.taken(metadata, photo, IGNORE_DEBUG));
    }

    @Test
    public void modifiedTimestampAcceptsBothJsonRepresentations() {
        for (String raw : new String[]{"1704067200", "\"1704067200\""}) {
            assertEquals(EXPECTED, PhotoTimestamps.modified(new JSONObject("{\"modified_timestamp\":" + raw + "}"), IGNORE_DEBUG));
        }
    }

    @Test
    public void timestampsInExistingFacebookExportFixtures() throws Exception {
        String[][] expected = {
                {"2017:11:11 19:49:19", "2015:07:17 15:49:18"},
                {"2017:11:11 19:49:19", "2015:07:21 04:57:27"}
        };
        for (int album = 0; album < expected.length; album++) {
            JSONObject data = new JSONObject(Files.readString(Paths.get(
                    "facebook-example", "posts", "album", album + ".json")));
            for (int i = 0; i < expected[album].length; i++) {
                JSONObject photo = data.getJSONArray("photos").getJSONObject(i);
                JSONObject metadata = photo.getJSONObject("media_metadata").optJSONObject("photo_metadata");
                if (metadata == null) {
                    metadata = photo;
                }
                assertEquals("album " + album + ", photo " + i, expected[album][i],
                        PhotoTimestamps.taken(metadata, photo, IGNORE_DEBUG));
            }
        }
    }

    @Test
    public void timestampsBeyond2038AreNotTruncated() {
        JSONObject metadata = new JSONObject("{\"taken_timestamp\":2147483648}");
        assertEquals("2038:01:19 03:14:08", PhotoTimestamps.taken(metadata, new JSONObject(), IGNORE_DEBUG));
    }

    @Test
    public void missingTakenTimestampRemainsUnknown() {
        assertNull(PhotoTimestamps.taken(new JSONObject(), new JSONObject(), IGNORE_DEBUG));
    }

    @Test
    public void missingModifiedTimestampKeepsExistingTodayFallback() {
        SimpleDateFormat format = new SimpleDateFormat("yyyy:MM:dd HH:mm:ss");
        String before = format.format(new Date());
        String timestamp = PhotoTimestamps.modified(new JSONObject(), IGNORE_DEBUG);
        String after = format.format(new Date());
        assertTrue(timestamp.compareTo(before) >= 0 && timestamp.compareTo(after) <= 0);
    }

    @Test
    public void invalidTimestampsFailAsJsonExceptions() {
        for (String raw : new String[]{"null", "true", "1.25", "\"not a date\"", "9223372036854775807"}) {
            JSONObject metadata = new JSONObject("{\"taken_timestamp\":" + raw + "}");
            assertThrows(JSONException.class, () -> PhotoTimestamps.taken(metadata, new JSONObject(), IGNORE_DEBUG));
            JSONObject modified = new JSONObject("{\"modified_timestamp\":" + raw + "}");
            assertThrows(JSONException.class, () -> PhotoTimestamps.modified(modified, IGNORE_DEBUG));
        }
    }
}

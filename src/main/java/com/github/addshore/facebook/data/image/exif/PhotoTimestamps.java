package com.github.addshore.facebook.data.image.exif;

import org.json.JSONException;
import org.json.JSONObject;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.function.Consumer;

final class PhotoTimestamps {
    private PhotoTimestamps() {}

    static String taken(JSONObject metadata, JSONObject photo, Consumer<String> debug) {
        for (String key : new String[]{"taken_timestamp", "modified_timestamp", "creation_timestamp"}) {
            if (metadata.has(key)) {
                String timestamp = formatTimestamp(metadata, key);
                debug.accept("DateTimeOriginal got from " + key + " of media file: " + metadata.get(key));
                return timestamp;
            }
        }
        if (photo.has("creation_timestamp")) {
            String timestamp = formatTimestamp(photo, "creation_timestamp");
            debug.accept("DateTimeOriginal got from creation_timestamp of facebook upload: " + photo.get("creation_timestamp"));
            return timestamp;
        }
        debug.accept("DateTimeOriginal could not find a source");
        return null;
    }

    static String modified(JSONObject metadata, Consumer<String> debug) {
        if (metadata.has("modified_timestamp")) {
            String timestamp = formatTimestamp(metadata, "modified_timestamp");
            debug.accept("ModifyDate got from modified_timestamp: " + metadata.get("modified_timestamp"));
            return timestamp;
        }
        debug.accept("ModifyDate could not find a source, using today");
        return format(new Date());
    }

    private static String formatTimestamp(JSONObject data, String key) {
        // Facebook exports may encode Unix seconds as a JSON number or a string.
        // Parse the whole value as a long, rather than truncating decimals or int-sized timestamps.
        Object value = data.get(key);
        try {
            if (!(value instanceof Number || value instanceof String)) {
                throw new NumberFormatException();
            }
            long seconds = Long.parseLong(value.toString());
            return format(new Date(Math.multiplyExact(seconds, 1000L)));
        } catch (NumberFormatException | ArithmeticException e) {
            throw new JSONException("Invalid Unix timestamp for " + key, e);
        }
    }

    private static String format(Date date) {
        return new SimpleDateFormat("yyyy:MM:dd HH:mm:ss").format(date);
    }
}

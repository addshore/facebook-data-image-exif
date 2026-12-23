package com.github.addshore.facebook.data.image.exif;

import com.thebuzzmedia.exiftool.ExifTool;
import com.thebuzzmedia.exiftool.ExifToolBuilder;
import com.thebuzzmedia.exiftool.exceptions.UnsupportedFeatureException;
import javafx.application.Application;
import javafx.application.Platform;
import javafx.collections.FXCollections;
import javafx.collections.ListChangeListener;
import javafx.collections.ObservableList;
import javafx.event.ActionEvent;
import javafx.event.EventHandler;
import javafx.scene.Scene;
import javafx.scene.control.*;
import javafx.scene.control.TextField;
import javafx.stage.DirectoryChooser;
import javafx.stage.FileChooser;
import javafx.stage.Stage;
import javafx.stage.WindowEvent;
import org.apache.commons.io.FilenameUtils;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.util.Objects;
import java.util.concurrent.TimeUnit;
import java.util.function.Function;


public class Main extends Application {

    private String version = "0.13";
    private Stage stage;
    private MainView view;

    public static void main(String[] args) {
        launch(args);
    }

    @Override
    public void start(Stage stage) throws Exception{
        this.stage = stage;

        stage.setTitle("Facebook Data Image Exif Tool");
        Scene dataEntryScene = this.getDataEntryScene( stage );

        //System.setProperty("exiftool.debug","True");

        stage.setScene( dataEntryScene );
        stage.show();

        if (getParameters().getRaw().contains("--smoke-test")) {
            Platform.runLater(() -> {
                if (!stage.isShowing() || !view.versionLabel.getText().equals("Version: " + version)) {
                    throw new IllegalStateException("Main window failed to initialize");
                }
                stage.getScene().getRoot().applyCss();
                stage.getScene().getRoot().layout();
                System.out.println("SMOKE_TEST_OK " + version);
                Platform.exit();
            });
        }
    }

    /**
     * Looks for an exiftool executable in the system PATH
     * where an exiftool executable would be any file that without an extension has the string name "exiftool"
     *
     * @return File
     * @throws FileNotFoundException
     */
    private File getExifToolFromPath() throws FileNotFoundException {
        for (String dirString: System.getenv("PATH").split(System.getProperty("path.separator"))) {
            File dir = new File(dirString);
            if ( dir.isDirectory() ) {
                for ( File file: Objects.requireNonNull(dir.listFiles())) {
                    String fileWithoutExt = FilenameUtils.removeExtension(file.getName());
                    if (fileWithoutExt.equals("exiftool")) {
                        return file;
                    }
                }
            }
        }
        throw new FileNotFoundException();
    }

    /**
     * For development and testing only, checks for the existence of the facebook-example directory
     * for use with pre populating the input fields to save time
     *
     * @return File
     * @throws FileNotFoundException
     */
    private File getDevTestFacebookExport() throws FileNotFoundException {
        File possibleDevTestExample = new File(System.getProperty("user.dir") + File.separator + "facebook-example");
        if( possibleDevTestExample.exists() ) {
            return possibleDevTestExample;
        }
        throw new FileNotFoundException();
    }

    private Boolean isWindows() {
        return System.getProperty("os.name").toLowerCase().contains("windows");
    }

    private Scene getDataEntryScene(final Stage stage) throws Exception {
        view = new MainView();

        view.versionLabel.setText("Version: " + this.version);

        view.hyperLinkAddshore.setOnAction(new EventHandler<ActionEvent>() {
            @Override
            public void handle(ActionEvent t) {
                getHostServices().showDocument("https://addshore.com/redirects/exiftool/writtenbylink");
            }
        });
        view.hyperLinkCoffee.setOnAction(new EventHandler<ActionEvent>() {
            @Override
            public void handle(ActionEvent t) {
                getHostServices().showDocument("https://addshore.com/redirects/exiftool/coffeelink");
            }
        });
        view.hyperLinkExif.setOnAction(new EventHandler<ActionEvent>() {
            @Override
            public void handle(ActionEvent t) {
                getHostServices().showDocument("https://addshore.com/redirects/exiftool/exiftoollink");
            }
        });

        if( isWindows() ){
            view.dirInput.setPromptText( "Example: C:\\Users\\example\\downloads\\extracted-facebook-export" );
            view.toolInput.setPromptText( "Example: C:\\Users\\example\\downloads\\exiftool.exe" );

        } else {
            view.dirInput.setPromptText("Example: /path/to/extracted-facebook-export");
            view.toolInput.setPromptText("Example: /usr/bin/exiftool");
        }

        view.hyperLinkExifHelp.setOnAction(event -> getHostServices().showDocument(
                "https://addshore.com/2020/04/add-exif-data-back-to-facebook-images-0-10/"));

        // Try to pre fill the data input field with the test data location for development
        try {
            final File devTestExportPath = getDevTestFacebookExport();
            view.dirInput.setText(devTestExportPath.getAbsolutePath());
        } catch( FileNotFoundException ignored ){
        }

        // Try to pre fill the exiftool input with a value from PATH
        try {
            final File exifToolFromPath = getExifToolFromPath();
            view.toolInput.setText(exifToolFromPath.getAbsolutePath());
            view.toolLabel.setText(view.toolLabel.getText() + " (found in your PATH)");
        } catch( FileNotFoundException ignored ){
            view.toolLabel.setText(view.toolLabel.getText() + " (downloadable below)");
        }

        view.runButton.setOnAction(this.getButtonClickEventHandler(false));
        view.dryRunButton.setOnAction(this.getButtonClickEventHandler(true));
        view.dirInputBrowse.setOnAction(getBrowseButtonClickEventHandler(view.dirInput, initialDirectory -> {
            DirectoryChooser chooser = new DirectoryChooser();
            chooser.setTitle("Select extracted Facebook export");
            chooser.setInitialDirectory(initialDirectory);
            return chooser.showDialog(stage);
        }));
        view.toolInputBrowse.setOnAction(getBrowseButtonClickEventHandler(view.toolInput, initialDirectory -> {
            FileChooser chooser = new FileChooser();
            chooser.setTitle("Select ExifTool executable");
            chooser.setInitialDirectory(initialDirectory);
            return chooser.showOpenDialog(stage);
        }));

        return new Scene(view.dataEntryView, 540, 330);
    }

    static EventHandler<ActionEvent> getBrowseButtonClickEventHandler(
            TextField input, Function<File, File> chooser) {
        return event -> {
            File selected = chooser.apply(getInitialBrowseDirectory(input.getText()));
            // A cancelled chooser returns null, so keep the existing path in the field.
            if (selected != null) {
                input.setText(selected.getPath());
            }
        };
    }

    private static File getInitialBrowseDirectory(String input) {
        if (input.isEmpty()) {
            return null;
        }
        File path = new File(input).getAbsoluteFile();
        File directory = path.isDirectory() ? path : path.getParentFile();
        return directory != null && directory.isDirectory() ? directory : null;
    }

    private EventHandler<ActionEvent> getButtonClickEventHandler( Boolean dryRun ) {
        return new EventHandler<ActionEvent>(){

            @Override
            public void handle(ActionEvent t){
                if( view.toolInput.getText().isEmpty() || view.dirInput.getText().isEmpty() ) {
                    Alert alert = new Alert(Alert.AlertType.ERROR, "Both fields must be filled", ButtonType.OK);
                    alert.showAndWait();
                    return;
                }

                File exiftoolFile = new File(view.toolInput.getText());
                if(!exiftoolFile.exists()) {
                    Alert alert = new Alert(Alert.AlertType.ERROR, "Can't find exiftool file " + exiftoolFile.getPath(), ButtonType.OK);
                    alert.showAndWait();
                    return;
                }

                // If on Windows and we have been given the dir instead of exe file, add the exe to the path
                if(isWindows() &&  exiftoolFile.isDirectory()) {
                    exiftoolFile = new File(exiftoolFile.getPath() + File.separator + "exiftool.exe");
                }

                // If on Windows we have not been given a path to a file called exiftool.exe then complain
                // The standard download from the exiftool website gives you exiftool(-k).exe :(
                if(isWindows() && !exiftoolFile.getPath().endsWith("exiftool.exe")) {
                    Alert alert = new Alert(Alert.AlertType.ERROR, "Please rename your " + exiftoolFile.getPath() + " to exiftool.exe", ButtonType.OK);
                    alert.showAndWait();
                    return;
                }

                final File dirFile;
                try {
                    dirFile = ExportPaths.findPostsDirectory(new File(view.dirInput.getText()));
                } catch (IOException e) {
                    Alert alert = new Alert(Alert.AlertType.ERROR, e.getMessage(), ButtonType.OK);
                    alert.showAndWait();
                    return;
                }

                try {
                    ObservableList<String> lines = FXCollections.observableArrayList();
                    ListView<String> listView = new ListView<>(lines);
                    listView.setEditable(false);

                    // Keep the list view scrolled to the bottom
                    lines.addListener((ListChangeListener<String>) c -> {
                        listView.scrollTo(listView.getItems().size() - 1 );
                    });

                    lines.add("Task is starting...");

                    stage.setScene(new Scene(listView, 800, 500));
                    stage.show();

                    // Try to create a fancy pooled and stay open exiftool
                    // TODO exif tool creation should be done as part of the task (not in the UI thread)
                    final ExifTool finalExifTool;
                    ExifTool exifTool;
                    boolean stayOpen = true;
                    try {
                        ExifToolBuilder builder = new ExifToolBuilder();
                        builder.withPath( exiftoolFile );

                        // If we have more than one processor, use a pool strategy of that size
                        if( Runtime.getRuntime().availableProcessors() > 1 ) {
                            builder.withPoolSize( Runtime.getRuntime().availableProcessors() );
                        }

                        builder.enableStayOpen();
                        exifTool = builder.build();
                    }
                     catch (UnsupportedFeatureException ex) {
                         // Fallback to just a pooled tool
                         ExifToolBuilder builder = new ExifToolBuilder();
                         builder.withPath( exiftoolFile );

                         // If we have more than two processors, use a pool strategy
                         if( Runtime.getRuntime().availableProcessors() > 2 ) {
                             // But always leave 1 processor totally free
                             builder.withPoolSize( Runtime.getRuntime().availableProcessors() - 1 );
                         }

                         stayOpen = false;
                         exifTool = builder.build();
                     }

                    finalExifTool = exifTool;

                    String initialStateMessage = "Version: " + version + "\n" +
                            "OS: " + System.getProperty("os.name") + "\n" +
                            "Exiftool: " + finalExifTool.getVersion() + "\n" +
                            "Exiftool Poolsize: " + Runtime.getRuntime().availableProcessors() + "\n" +
                            "Exiftool Stayopen: " + stayOpen + "\n" +
                            "Debug: " + view.debugCheckbox.isSelected() + "\n" +
                            "Dry run: " + dryRun + "\n" +
                            "-------------------------------------------------";
                    System.out.println(initialStateMessage);

                    ProcessingTask task = new ProcessingTask(
                            lines,
                            dirFile,
                            finalExifTool,
                            initialStateMessage,
                            new MainOptions(
                                    view.debugCheckbox.isSelected(),
                                    dryRun,
                                    view.overwriteCheckbox.isSelected()
                            )
                    );

                    // Make sure if the window is closed while task is still running, everything exits
                    // There is probably a nicer way to do all of this, but this should do for now...
                    Platform.setImplicitExit(true);
                    stage.setOnCloseRequest(new EventHandler<WindowEvent>() {
                        @Override
                        public void handle(WindowEvent t) {
                            // Cancel the task (will stop processing & close exiftool etc)
                            task.cancel();

                            if(!task.taskIsTidy) {
                                // Wait for a bit for the task to finish tidying up (taskIsTidy will be true when that is done)
                                // This does lock the UI for 1 second, but this was while the task was executing, so the user probably expects some delay.
                                // There is probably a cleaner way to do this....
                                try {
                                    TimeUnit.SECONDS.sleep(2);
                                } catch (InterruptedException ignored) {
                                }
                            }

                            // Force the whole thing to come down..
                            Platform.exit();
                            System.exit(0);
                        }
                    });

                    // Start a single simple thread
                    Thread th = new Thread(task);
                    th.setDaemon(true);
                    th.start();

                } catch (Exception e) {
                    e.printStackTrace();
                }
            }
        };
    }

}

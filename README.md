# Facebook Data Image Exif Tool

[![Release](https://img.shields.io/github/release/addshore/facebook-data-image-exif.svg?style=flat-square)](https://github.com/addshore/facebook-data-image-exif/releases/latest)
![GitHub Workflow Status](https://github.com/addshore/facebook-data-image-exif/actions/workflows/maven.yml/badge.svg)
[![Software License](https://img.shields.io/badge/license-MIT-brightgreen.svg?style=flat-square)](LICENSE)


A simple tool, written in Java, to add EXIF data back to images downloaded in a Facebook data export.

Version 0.13 supports the original and newer Facebook export directory layouts.

Instructions can be found [here](https://addshore.com/2020/04/add-exif-data-back-to-facebook-images-0-10/)

Downloads can be found on [the releases page!](https://github.com/addshore/facebook-data-image-exif/releases).
Choose the JAR for your operating system and CPU (Linux x64, Windows x64, Intel Mac or Apple Silicon Mac).
Install Java 11 or later and [ExifTool](https://exiftool.org/), then run:

```sh
java -jar facebook-data-image-exif-<platform>.jar
```

JavaFX is included in the platform-specific JAR. The JAR does not include a Java runtime or ExifTool.

![](https://i.imgur.com/1pKZNPC.png)

## Development

You need [JDK 11](https://openjdk.java.net/projects/jdk/11/).

```sh
sudo apt-get install openjdk-11-jdk maven
```

You can build a JAR using Maven:

```sh
JAVA_HOME=/usr/lib/jvm/java-11-openjdk-amd64/ mvn clean package
```

### Github Actions

Github actions are configured on this repository and will build JARs for you.

Each platform job launches its assembled JAR before uploading it as a build artifact. You will find the JARs in the build output of Pull Requests.

### Releasing

Bump the version in 2 places in code, and write the CHANGELOG.

Navigate to the Github Actions build for the commit that you are looking to release from.

Test the jar locally. =]

Make the release:
- "Draft a new release on Github"
- Enter the tag for the version you coded in
- Enter the changelog into the release description
- Download the platform-specific JARs from the successful build of the release commit
- Attach all tested platform JARs to the release
- Hit "Publish release"
- TADA!

## Further Reading

- This tool (in a PHP form) was [originally created in 2016](https://addshore.com/2016/09/add-exif-data-back-to-facebook-images/).
- It was [converted to Java in 2018](https://addshore.com/2019/02/add-exif-data-back-to-facebook-images-0-1/)
- And then most recently updated [in 2020](https://addshore.com/2020/04/add-exif-data-back-to-facebook-images-0-10/)

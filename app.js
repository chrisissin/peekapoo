// Your web app's Firebase configuration
const firebaseConfig = {
  apiKey: "AIzaSyDLbgcGbx4CLzUUyOiA_Wno1ZoeykihMX8",
  authDomain: "peekapo-e9f64.firebaseapp.com",
  projectId: "peekapo-e9f64",
  storageBucket: "peekapo-e9f64.appspot.com",
  messagingSenderId: "268854529090",
  appId: "1:268854529090:web:77508b89ed83b18fc731db",
  measurementId: "G-QMRC0DRCZF"
};

// Initialize Firebase
firebase.initializeApp(firebaseConfig);

// Get references to UI elements
const loginButton = document.getElementById('login-button');
const logoutButton = document.getElementById('logout-button');
const userInfoDiv = document.getElementById('user-info');
const userNameP = document.getElementById('user-name');

// Initialize Firebase Authentication and get a reference to the service
const auth = firebase.auth();

// Set up login button click event
loginButton.addEventListener('click', () => {
    const provider = new firebase.auth.GoogleAuthProvider();
    auth.signInWithPopup(provider)
        .then((result) => {
            console.log(result);
            showUserInfo(result.user);
        })
        .catch((error) => {
            console.error(error);
        });
});

// Set up logout button click event
logoutButton.addEventListener('click', () => {
    auth.signOut()
        .then(() => {
            console.log('User signed out');
            hideUserInfo();
        })
        .catch((error) => {
            console.error(error);
        });
});

// Show user information
function showUserInfo(user) {
    userNameP.textContent = `Hello, ${user.displayName}!`;
    userInfoDiv.style.display = 'block';
    loginButton.style.display = 'none';
}

// Hide user information
function hideUserInfo() {
    userInfoDiv.style.display = 'none';
    loginButton.style.display = 'block';
}

// Monitor auth state and update UI accordingly
auth.onAuthStateChanged((user) => {
    if (user) {
        showUserInfo(user);
    } else {
        hideUserInfo();
    }
});
